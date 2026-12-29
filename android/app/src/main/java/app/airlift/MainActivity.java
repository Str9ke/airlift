package app.airlift;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.ContentValues;
import android.content.Intent;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Coquille Android d'AirLift : l'interface est servie depuis GitHub Pages et mise en cache
 * (service worker) → chaque nouvelle version web est installée automatiquement au lancement.
 * L'APK lui-même vérifie android.json et propose sa mise à jour.
 */
public class MainActivity extends Activity {
    private static final int FILE_REQ = 42, LOGIN_REQ = 43, CONFIRM_REQ = 44;
    private WebView web, printWeb;
    private GarminAccess garmin;
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private int loginCall, confirmCall;
    /** Vrai quand la page affichée est bien AirLift : seule elle peut utiliser l'accès Garmin. */
    private volatile boolean trusted = false;
    private ValueCallback<Uri[]> fileCallback;
    /** Vrai quand le tout premier chargement a échoué faute de réseau : on sert alors la copie embarquée. */
    private volatile boolean forceLocal = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        garmin = new GarminAccess(this);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0B1220);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);
        web.addJavascriptInterface(new Bridge(), "AirLiftNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap i) { trusted = url.startsWith(BuildConfig.WEB_URL); }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (u.toString().startsWith(BuildConfig.WEB_URL)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) { return localAsset(req); }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && !forceLocal) {
                    // hors ligne au premier lancement : on démarre sur la copie embarquée (même adresse → mêmes données)
                    forceLocal = true;
                    v.post(() -> v.loadUrl(BuildConfig.WEB_URL));
                    return;
                }
                if (req.isForMainFrame()) {
                    v.loadDataWithBaseURL(null, "<html><body style='background:#0b1220;color:#eef3fb;font-family:sans-serif;padding:40px;text-align:center'>"
                            + "<h2>AirLift</h2><p>Connexion nécessaire pour le tout premier lancement.<br>Ensuite l'application fonctionne hors ligne.</p>"
                            + "<button style='padding:12px 20px;border-radius:12px;border:0;background:#4fd1c5;font-weight:700' onclick=\"location.href='" + BuildConfig.WEB_URL + "'\">Réessayer</button></body></html>",
                            "text/html", "utf-8", null);
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try { startActivityForResult(i, FILE_REQ); } catch (Exception e) { fileCallback = null; return false; }
                return true;
            }
        });
        // retour du réseau : on repasse sur la version en ligne (la page se met à jour d'elle-même)
        try {
            getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network n) { forceLocal = false; }
            });
        } catch (Exception ignored) { }
        if (state != null) web.restoreState(state); else web.loadUrl(BuildConfig.WEB_URL);
        checkApkUpdate(false);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == FILE_REQ && fileCallback != null) {
            Uri[] r = (res == RESULT_OK && data != null && data.getData() != null) ? new Uri[]{data.getData()} : null;
            fileCallback.onReceiveValue(r);
            fileCallback = null;
        }
        if (req == LOGIN_REQ) {
            String t = res == RESULT_OK && data != null ? data.getStringExtra(GarminLoginActivity.TICKET) : null;
            if (t == null) reply(loginCall, false, "ANNULE");
            else work(loginCall, () -> { garmin.exchange(t); return ""; });
        }
        if (req == CONFIRM_REQ) { if (res == RESULT_OK) work(confirmCall, () -> { garmin.unlock(); return ""; }); else reply(confirmCall, false, "ANNULE"); }
        super.onActivityResult(req, res, data);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.airliftBack ? window.airliftBack() : false", v -> {
            if (!"true".equals(v)) {
                if (web.canGoBack()) web.goBack(); else finish();
            }
        });
    }

    // ------------------------------------------------------------------ copie embarquée (hors ligne)
    private WebResourceResponse localAsset(WebResourceRequest req) {
        if (!forceLocal || !"GET".equals(req.getMethod())) return null;
        String url = req.getUrl().toString();
        if (!url.startsWith(BuildConfig.WEB_URL)) return null;
        String rel = req.getUrl().getPath();
        String base = Uri.parse(BuildConfig.WEB_URL).getPath();
        rel = rel != null && base != null && rel.length() > base.length() ? rel.substring(base.length()) : "";
        if (rel.isEmpty()) rel = "index.html";
        if (rel.endsWith("version.json") || rel.endsWith("android.json")) return null;
        try {
            InputStream in = getAssets().open("www/" + rel);
            WebResourceResponse r = new WebResourceResponse(mimeOf(rel), "UTF-8", in);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-store");
            h.put("Access-Control-Allow-Origin", "*");
            r.setResponseHeaders(h);
            return r;
        } catch (Exception e) { return null; }
    }

    private static String mimeOf(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".jpg")) return "image/jpeg";
        if (p.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------------ pont JS
    private File backupFile() { return new File(getFilesDir(), "airlift-backup.json"); }

    private class Bridge {
        @JavascriptInterface
        public String getSeed() {
            try (InputStream in = getAssets().open("seed.json")) { return readAll(in); } catch (Exception e) { return null; }
        }

        @JavascriptInterface
        public void saveBackup(String json) {
            try {
                File tmp = new File(getFilesDir(), "airlift-backup.tmp");
                try (OutputStream o = new FileOutputStream(tmp)) { o.write(json.getBytes(StandardCharsets.UTF_8)); }
                File dst = backupFile();
                if (dst.exists()) {
                    File prev = new File(getFilesDir(), "airlift-backup.prev.json");
                    prev.delete();
                    dst.renameTo(prev);
                }
                tmp.renameTo(dst);
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String loadBackup() {
            try { return new String(Files.readAllBytes(backupFile().toPath()), StandardCharsets.UTF_8); } catch (Exception e) { return null; }
        }

        @JavascriptInterface
        public boolean exportFile(String name, String content) {
            try {
                byte[] b = content.getBytes(StandardCharsets.UTF_8);
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    cv.put(MediaStore.Downloads.MIME_TYPE, "application/json");
                    cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/AirLift");
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    try (OutputStream o = getContentResolver().openOutputStream(uri)) { o.write(b); }
                } else {
                    File dir = new File(getExternalFilesDir(null), "sauvegardes");
                    dir.mkdirs();
                    try (OutputStream o = new FileOutputStream(new File(dir, name))) { o.write(b); }
                }
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String garminState() { return "{\"secure\":" + garmin.secure() + ",\"linked\":" + garmin.linked() + "}"; }

        @JavascriptInterface
        public void garminLink(int id) {
            if (!trusted) return;
            runOnUiThread(() -> { loginCall = id; startActivityForResult(new Intent(MainActivity.this, GarminLoginActivity.class), LOGIN_REQ); });
        }

        @JavascriptInterface
        public void garminUnlock(int id) { if (trusted) runOnUiThread(() -> confirm(id)); }

        @JavascriptInterface
        public void garminGet(int id, String path) { if (trusted) work(id, () -> garmin.get(path)); }

        @JavascriptInterface
        public void garminUnlink() { if (trusted) garmin.unlink(); }

        @JavascriptInterface
        public void openGarminConnect() {
            runOnUiThread(() -> {
                Intent i = getPackageManager().getLaunchIntentForPackage("com.garmin.android.apps.connectmobile");
                if (i != null) startActivity(i); else Toast.makeText(MainActivity.this, "Garmin Connect n'est pas installé", Toast.LENGTH_SHORT).show();
            });
        }

        @JavascriptInterface
        public void printReport(String title, String html) { runOnUiThread(() -> print(title, html)); }

        @JavascriptInterface
        public String appVersion() { return BuildConfig.VERSION_NAME; }

        @JavascriptInterface
        public void checkApkUpdate() { MainActivity.this.checkApkUpdate(true); }
    }

    // ------------------------------------------------------------------ accès Garmin (voir GarminAccess)
    private interface Job { String run() throws Exception; }

    private void work(int id, Job j) {
        io.execute(() -> {
            try { reply(id, true, j.run()); } catch (Exception e) { reply(id, false, e.getMessage() == null ? "Erreur inattendue." : e.getMessage()); }
        });
    }
    private void reply(int id, boolean ok, String body) {
        runOnUiThread(() -> { if (trusted) web.evaluateJavascript("window.airliftGarmin&&window.airliftGarmin(" + id + "," + ok + "," + JSONObject.quote(body) + ")", null); });
    }

    /** Empreinte ou code du téléphone, puis ouverture du coffre. */
    private void confirm(int id) {
        if (garmin.open()) { reply(id, true, ""); return; }
        String title = "Accès à Garmin", why = "Confirme que c'est toi pour lire ta séance";
        if (Build.VERSION.SDK_INT < 29) {
            Intent i = getSystemService(KeyguardManager.class).createConfirmDeviceCredentialIntent(title, why);
            if (i == null) { reply(id, false, "Active d'abord un verrouillage d'écran."); return; }
            confirmCall = id;
            startActivityForResult(i, CONFIRM_REQ);
            return;
        }
        BiometricPrompt.Builder b = new BiometricPrompt.Builder(this).setTitle(title).setSubtitle(why);
        if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
        else b.setDeviceCredentialAllowed(true);
        b.build().authenticate(new CancellationSignal(), getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) { work(id, () -> { garmin.unlock(); return ""; }); }

            @Override
            public void onAuthenticationError(int code, CharSequence msg) {
                boolean cancel = code == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED || code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED;
                reply(id, false, cancel ? "ANNULE" : String.valueOf(msg));
            }
        });
    }

    // ------------------------------------------------------------------ rapport en PDF (dialogue d'impression Android)
    private void print(String title, String html) {
        printWeb = new WebView(this); // gardé en champ : Android le lit pendant toute la durée du dialogue
        printWeb.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView v, String url) {
                getSystemService(PrintManager.class).print(title, v.createPrintDocumentAdapter(title),
                        new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).setMinMargins(PrintAttributes.Margins.NO_MARGINS).build());
            }
        });
        printWeb.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private static String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toString("UTF-8");
    }

    // ------------------------------------------------------------------ mise à jour de l'APK
    private void checkApkUpdate(boolean manual) {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(BuildConfig.WEB_URL + "android.json?t=" + System.currentTimeMillis()).openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                JSONObject j = new JSONObject(readAll(c.getInputStream()));
                int code = j.getInt("versionCode");
                String name = j.optString("versionName", "");
                String apk = j.getString("apk");
                if (code > BuildConfig.VERSION_CODE) {
                    runOnUiThread(() -> new AlertDialog.Builder(this)
                            .setTitle("Mise à jour AirLift " + name)
                            .setMessage(j.optString("notes", "Une nouvelle version de l'application est disponible."))
                            .setPositiveButton("Installer", (d, w) -> downloadAndInstall(apk))
                            .setNegativeButton("Plus tard", null).show());
                } else if (manual) {
                    runOnUiThread(() -> Toast.makeText(this, "Application Android à jour (" + BuildConfig.VERSION_NAME + ")", Toast.LENGTH_SHORT).show());
                }
            } catch (Exception e) {
                if (manual) runOnUiThread(() -> Toast.makeText(this, "Vérification impossible (hors ligne ?)", Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    private void downloadAndInstall(String apkUrl) {
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(this, "Autorise AirLift à installer des mises à jour, puis relance la mise à jour.", Toast.LENGTH_LONG).show();
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            return;
        }
        Toast.makeText(this, "Téléchargement de la mise à jour…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            try {
                File dir = new File(getExternalFilesDir(null), "updates");
                dir.mkdirs();
                File f = new File(dir, "airlift-update.apk");
                HttpURLConnection c = (HttpURLConnection) new URL(apkUrl).openConnection();
                c.setInstanceFollowRedirects(true);
                try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(f)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                }
                Uri uri = androidx.core.content.FileProvider.getUriForFile(this, "app.airlift.files", f);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                runOnUiThread(() -> startActivity(i));
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "Échec du téléchargement : " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }).start();
    }
}
