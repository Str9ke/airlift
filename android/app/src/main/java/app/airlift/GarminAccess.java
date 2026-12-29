package app.airlift;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.security.keystore.UserNotAuthenticatedException;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;

/**
 * Accès au compte Garmin, gardé uniquement dans ce téléphone.
 * - Jamais de mot de passe : la connexion se fait sur la page de Garmin (GarminLoginActivity), qui remet un ticket à usage unique.
 * - Les jetons sont chiffrés (AES-256-GCM) avec une clé tirée au hasard, elle-même chiffrée par une clé RSA de l'Android
 *   Keystore : non exportable, inutilisable sans empreinte ou code datant de moins d'une minute.
 *   Écrire ne demande que la clé publique : un jeton renouvelé est toujours enregistré, même si la minute est passée.
 * - Fichier hors sauvegardes Android. Jeton d'accès en mémoire 10 minutes au plus, jamais transmis à la page web.
 * - Lecture seule : seules les adresses de ALLOWED sont acceptées, en GET.
 */
final class GarminAccess {
    /** Accès à refaire (expiré, coupé, clé détruite). */
    static final class Relink extends Exception { Relink() { super("RELIER"); } }

    static final String SERVICE = "https://mobile.integration.garmin.com/gcm/android";
    private static final String KEY = "airlift-garmin-v1";
    static final int AUTH_SECONDS = 60;
    private static final long RAM_MS = 10 * 60_000L;
    private static final String[] CLIENTS = {"GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2", "GARMIN_CONNECT_MOBILE_ANDROID_DI_2024Q4", "GARMIN_CONNECT_MOBILE_ANDROID_DI"};
    private static final Pattern ALLOWED = Pattern.compile("activitylist-service/activities/search/activities\\?start=\\d{1,4}&limit=\\d{1,2}"
            + "|activity-service/activity/\\d{5,16}/(splits|weather|details\\?maxChartSize=\\d{1,6}&maxPolylineSize=0)"
            + "|userstats-service/wellness/daily/[A-Za-z0-9%._~-]{1,90}\\?fromDate=\\d{4}-\\d\\d-\\d\\d&untilDate=\\d{4}-\\d\\d-\\d\\d&metricId=60");
    private static final OAEPParameterSpec OAEP = new OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT);

    private final Context ctx;
    private final File file;
    private String access;
    private long ramEnd;
    private boolean refused;

    GarminAccess(Context c) { ctx = c.getApplicationContext(); file = new File(ctx.getNoBackupFilesDir(), "garmin.bin"); }

    boolean secure() { return ctx.getSystemService(KeyguardManager.class).isDeviceSecure(); }
    boolean linked() { return file.exists(); }
    synchronized boolean open() { return access != null && System.currentTimeMillis() < ramEnd; }

    synchronized void unlink() {
        access = null;
        file.delete();
        try { KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null); ks.deleteEntry(KEY); } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------------ connexion et renouvellement
    /** Ticket à usage unique remis par la page Garmin -> jetons, aussitôt chiffrés. */
    synchronized void exchange(String ticket) throws Exception {
        int last = 0;
        for (String client : CLIENTS) {
            Reply r = token(client, "client_id=" + enc(client) + "&service_ticket=" + enc(ticket) + "&grant_type="
                    + enc("https://connectapi.garmin.com/di-oauth2-service/oauth/grant/service_ticket") + "&service_url=" + enc(SERVICE));
            if (r.code == 200) { newKey(); keep(new JSONObject(r.body), client, null); return; }
            last = r.code;
            if (last == 429) break;
        }
        throw new Exception(last == 429 ? "Garmin limite les connexions pour le moment. Réessaie dans une heure." : "Garmin a refusé la connexion (code " + last + ").");
    }

    /** À appeler juste après la confirmation par empreinte ou code. */
    synchronized void unlock() throws Exception {
        if (open()) return;
        JSONObject j;
        try { j = read(); } catch (UserNotAuthenticatedException e) { throw new Exception("Confirmation expirée. Relance l'analyse."); }
        // clé détruite par Android (verrouillage d'écran supprimé) ou fichier illisible : il faut se reconnecter
        catch (KeyPermanentlyInvalidatedException | java.security.UnrecoverableKeyException | javax.crypto.AEADBadTagException | java.io.IOException | org.json.JSONException e) { unlink(); throw new Relink(); }
        // panne passagère de la zone sécurisée : l'accès est gardé
        catch (java.security.GeneralSecurityException | java.security.ProviderException e) { throw new Exception("La zone sécurisée du téléphone ne répond pas. Réessaie ; si ça dure, coupe l'accès (Gérer) et relie ton compte."); }
        if (!refused && j.getLong("end") - System.currentTimeMillis() > 5 * 60_000L) { hold(j.getString("access")); return; }
        String client = j.getString("client"), old = j.getString("refresh");
        Reply r = token(client, "grant_type=refresh_token&client_id=" + enc(client) + "&refresh_token=" + enc(old));
        if (r.code == 400 || r.code == 401) { unlink(); throw new Relink(); }
        if (r.code != 200) throw new Exception(r.code == 429 ? "Garmin limite les demandes. Réessaie dans une heure." : "Garmin ne renouvelle pas l'accès pour le moment (code " + r.code + ").");
        keep(new JSONObject(r.body), client, old);
        refused = false;
    }

    private void keep(JSONObject r, String client, String old) throws Exception {
        String a = r.getString("access_token");
        write(new JSONObject().put("access", a).put("end", System.currentTimeMillis() + r.getLong("expires_in") * 1000)
                .put("refresh", r.has("refresh_token") ? r.getString("refresh_token") : old).put("client", client));
        hold(a);
    }
    private void hold(String a) { access = a; ramEnd = System.currentTimeMillis() + RAM_MS; }

    // ------------------------------------------------------------------ lecture chez Garmin
    String get(String path) throws Exception {
        if (!ALLOWED.matcher(path).matches()) throw new Exception("Lecture non autorisée.");
        String a;
        synchronized (this) { if (!open()) throw new Exception("Confirmation expirée. Relance l'analyse."); a = access; }
        HttpURLConnection c = (HttpURLConnection) new URL(BuildConfig.GARMIN_API + path).openConnection();
        c.setRequestProperty("Authorization", "Bearer " + a);
        c.setRequestProperty("Accept", "application/json");
        Reply r = send(c, null);
        if (r.code == 204) return "";
        if (r.code == 401) { synchronized (this) { access = null; refused = true; } throw new Exception("Garmin demande un nouvel accès. Relance l'analyse."); }
        if (r.code != 200) throw new Exception(r.code == 429 ? "Garmin limite les demandes. Réessaie dans une heure." : "Garmin répond par une erreur (code " + r.code + ").");
        return r.body;
    }

    private static final class Reply { final int code; final String body; Reply(int c, String b) { code = c; body = b; } }

    private static Reply token(String client, String form) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(BuildConfig.GARMIN_AUTH).openConnection();
        c.setRequestProperty("Authorization", "Basic " + Base64.encodeToString((client + ":").getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP));
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        return send(c, form);
    }
    private static Reply send(HttpURLConnection c, String form) throws Exception {
        c.setInstanceFollowRedirects(false); // l'accès ne suit jamais une redirection vers un autre serveur
        c.setConnectTimeout(15000);
        c.setReadTimeout(40000);
        c.setUseCaches(false);
        c.setRequestProperty("User-Agent", "GCM-Android-5.23");
        try {
            if (form != null) { c.setRequestMethod("POST"); c.setDoOutput(true); try (OutputStream o = c.getOutputStream()) { o.write(form.getBytes(StandardCharsets.UTF_8)); } }
            int code = c.getResponseCode();
            if (code != 200) return new Reply(code, "");
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] b = new byte[32768];
                int n;
                while ((n = in.read(b)) > 0) bo.write(b, 0, n);
                return new Reply(code, bo.toString("UTF-8"));
            }
        } catch (java.io.IOException e) { throw new Exception("Connexion à Garmin impossible. Vérifie ton réseau."); }
        finally { c.disconnect(); }
    }
    private static String enc(String s) throws Exception { return URLEncoder.encode(s, "UTF-8"); }

    // ------------------------------------------------------------------ coffre
    private void newKey() throws Exception {
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_DECRYPT).setKeySize(2048)
                .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA1).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                .setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= 30) b.setUserAuthenticationParameters(AUTH_SECONDS, KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL);
        else b.setUserAuthenticationValidityDurationSeconds(AUTH_SECONDS);
        if (Build.VERSION.SDK_INT >= 35) b.setUnlockedDeviceRequired(true); // avant Android 15, cette option bloque parfois à tort
        KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore");
        g.initialize(b.build());
        g.generateKeyPair();
    }

    /** Format : 2 octets (taille de la clé chiffrée) | clé chiffrée | 12 octets d'IV | données. */
    private void write(JSONObject j) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        PublicKey pub = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(ks.getCertificate(KEY).getPublicKey().getEncoded()));
        byte[] k = new byte[32], iv = new byte[12];
        SecureRandom rnd = new SecureRandom();
        rnd.nextBytes(k);
        rnd.nextBytes(iv);
        Cipher w = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        w.init(Cipher.ENCRYPT_MODE, pub, OAEP);
        byte[] wk = w.doFinal(k);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(k, "AES"), new GCMParameterSpec(128, iv));
        byte[] ct = c.doFinal(j.toString().getBytes(StandardCharsets.UTF_8));
        java.util.Arrays.fill(k, (byte) 0);
        File tmp = new File(file.getPath() + ".tmp");
        try (FileOutputStream o = new FileOutputStream(tmp)) {
            o.write(wk.length >> 8);
            o.write(wk.length & 255);
            o.write(wk);
            o.write(iv);
            o.write(ct);
            o.getFD().sync();
        }
        if (!tmp.renameTo(file)) throw new Exception("Enregistrement de l'accès impossible.");
    }

    private JSONObject read() throws Exception {
        byte[] d = Files.readAllBytes(file.toPath());
        int n = (d[0] & 255) << 8 | d[1] & 255;
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        PrivateKey key = (PrivateKey) ks.getKey(KEY, null);
        if (key == null) throw new java.security.UnrecoverableKeyException("clé absente");
        Cipher w = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        w.init(Cipher.DECRYPT_MODE, key, OAEP);
        byte[] k = w.doFinal(d, 2, n);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(k, "AES"), new GCMParameterSpec(128, d, 2 + n, 12));
        byte[] pt = c.doFinal(d, 14 + n, d.length - 14 - n);
        java.util.Arrays.fill(k, (byte) 0);
        return new JSONObject(new String(pt, StandardCharsets.UTF_8));
    }
}
