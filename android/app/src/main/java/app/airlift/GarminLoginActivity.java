package app.airlift;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.Html;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Connexion sur la page officielle de Garmin. L'appli n'y injecte rien et ne lit aucun champ : elle attend seulement
 * le ticket à usage unique que Garmin remet à la fin, et affiche les messages que Garmin lui confie. Captures d'écran bloquées, cookies effacés en sortant.
 */
public class GarminLoginActivity extends Activity {
    static final String TICKET = "ticket";
    private static final Pattern ST = Pattern.compile("\"(ST-[A-Za-z0-9._-]{8,200})\"");
    private static final int DARK = 0xFF121212;
    private WebView web;
    private TextView bar;
    private boolean done, seen;
    private AlertDialog box;
    private int limit;
    private long limitAt;
    private final List<String> steps = new ArrayList<>();
    private final Runnable slow = () -> { if (!seen && !done) { note("rien après 20 s"); bar.setText("La page tarde à s'afficher. Touche « Bloqué ? »."); } };

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(DARK);
        root.setFitsSystemWindows(true);
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setBackgroundColor(0xFF1B2A41);
        bar = text("Chargement de la page de Garmin…", 14, 0xFFEEF3FB);
        top.addView(bar, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView help = text("Bloqué ?", 14, 0xFF7CC4FF);
        help.setOnClickListener(v -> stuck());
        top.addView(help);
        TextView quit = text("Fermer", 14, 0xFF7CC4FF);
        quit.setOnClickListener(v -> finish());
        top.addView(quit);
        root.addView(top, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        web = new WebView(this);
        web.setBackgroundColor(DARK); // page Garmin en thème sombre, au fond transparent
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        // crochet prévu par la page Garmin pour les applications : elle y annonce la fin de la connexion
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void handleEvent(String json) { runOnUiThread(() -> event(String.valueOf(json))); }
        }, "GMNEventHandler");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (!r.isForMainFrame()) return false;
                Uri u = r.getUrl();
                if (ticket(u)) return true;
                if (garmin(u)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true; // aucun autre site ne s'ouvre dans cette fenêtre
            }
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                if (!r.isForMainFrame() || garmin(r.getUrl())) return null;
                return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0])); // rien ne part ailleurs, formulaires compris
            }
            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap i) {
                Uri u = Uri.parse(url);
                if (ticket(u)) { v.stopLoading(); return; }
                if (!garmin(u)) { v.stopLoading(); note("site bloqué"); bar.setText("Site inconnu bloqué. Reviens en arrière."); return; }
                note("page " + u.getPath());
                bar.setText("Page officielle de Garmin : " + u.getHost());
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                note("réseau " + e.getErrorCode() + " " + r.getUrl().getHost() + r.getUrl().getPath());
                if (r.isForMainFrame() && garmin(r.getUrl())) tell("Page inaccessible", "La page de Garmin ne répond pas. Vérifie ta connexion internet.", "Réessayer", GarminLoginActivity.this::load);
            }
            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
                if (!garmin(r.getUrl())) return;
                int code = e.getStatusCode();
                note("code " + code + " " + r.getUrl().getPath());
                if (code == 429 || code == 403) { limit = code; limitAt = SystemClock.elapsedRealtime(); }
                if (r.isForMainFrame()) tell("Page refusée par Garmin", hint("Garmin répond par une erreur (code " + code + ")."), "Réessayer", GarminLoginActivity.this::load);
            }
        });
        load();
    }

    private TextView text(String t, int size, int color) {
        TextView v = new TextView(this);
        int p = Math.round(12 * getResources().getDisplayMetrics().density);
        v.setText(t); v.setTextSize(size); v.setTextColor(color); v.setPadding(p, p, p, p);
        return v;
    }
    private void load() {
        seen = false;
        web.loadUrl(BuildConfig.GARMIN_SSO + "?clientId=GCM_ANDROID_DARK&service=" + Uri.encode(GarminAccess.SERVICE));
        web.removeCallbacks(slow);
        web.postDelayed(slow, 20_000);
    }

    /**
     * Garmin n'écrit pas ses messages dans la page (mot de passe refusé, code expiré, trop d'essais) : il les confie à
     * l'application, qui doit les afficher. Sans cela la page semble figée.
     */
    private void event(String json) {
        if (done || !garmin(Uri.parse(String.valueOf(web.getUrl())))) return;
        seen = true;
        Matcher m = ST.matcher(json);
        if (m.find()) { finishWith(m.group(1)); return; }
        JSONObject j, d;
        try { j = new JSONObject(json); } catch (JSONException e) { note("message illisible"); return; }
        d = j.optJSONObject("data");
        String type = j.optString("eventType");
        note(type + " " + j.optString("flowName") + " " + j.optString("logMessage"));
        if (type.equals("COMMUNICATION")) {
            JSONObject c = d == null ? null : d.optJSONObject("communication");
            String msg = c == null ? "" : Html.fromHtml(c.optString("message"), Html.FROM_HTML_MODE_COMPACT).toString().trim();
            if (!msg.isEmpty()) tell("Message de Garmin", hint(msg), "OK", null);
        }
        else if (type.equals("SESSION_EXPIRED")) tell("Page expirée", "Garmin a fermé cette page de connexion, souvent parce qu'elle est restée ouverte trop longtemps. Recommence.", "Recommencer", this::load);
        else if (type.equals("USER_AUTHENTICATED")) tell("Connexion incomplète", "Garmin a accepté ta connexion mais n'a pas donné l'accès. Recommence.", "Recommencer", this::load);
        else if (type.equals("USER_EXIT")) tell("Connexion refusée", "Garmin a arrêté la connexion pour ce compte.", "Fermer", this::finish);
    }
    private String hint(String msg) {
        if (limit == 0 || SystemClock.elapsedRealtime() - limitAt > 5000) return msg;
        return msg + (limit == 429 ? "\n\nGarmin limite les essais pour le moment (429). Attends une heure avant de recommencer."
                : "\n\nGarmin a bloqué cet essai (403). Essaie avec une autre connexion : 4G au lieu du Wi-Fi, ou l'inverse.");
    }
    private void tell(String title, String msg, String button, Runnable then) {
        if (isFinishing()) return;
        if (box != null) box.dismiss();
        box = new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert).setTitle(title).setMessage(msg)
                .setPositiveButton(button, (x, w) -> { if (then != null) then.run(); }).show();
    }

    // ------------------------------------------------------------------ « Bloqué ? » : étapes techniques à copier
    /** Étapes, chemins et codes seulement : jamais le texte des champs ni celui des messages. */
    private void note(String s) { steps.add(s.length() > 120 ? s.substring(0, 120) : s); if (steps.size() > 25) steps.remove(0); }
    private void stuck() {
        android.content.pm.PackageInfo w = WebView.getCurrentWebViewPackage();
        String t = "AirLift " + BuildConfig.VERSION_NAME + " · Android " + Build.VERSION.RELEASE + " · WebView " + (w == null ? "?" : w.versionName)
                + "\n" + String.join("\n", steps);
        if (box != null) box.dismiss();
        box = new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert).setTitle("Connexion bloquée ?")
                .setMessage("Les captures d'écran sont interdites ici pour protéger ton mot de passe. Copie plutôt ces étapes : elles ne contiennent ni e-mail ni mot de passe.\n\n" + t)
                .setPositiveButton("Copier", (x, i) -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("AirLift", t)))
                .setNeutralButton("Recharger la page", (x, i) -> load())
                .setNegativeButton("Fermer", null).show();
    }

    private static boolean garmin(Uri u) {
        String h = u.getHost(), sso = Uri.parse(BuildConfig.GARMIN_SSO).getHost();
        return h != null && (h.equals(sso) || "https".equals(u.getScheme()) && (h.equals("garmin.com") || h.endsWith(".garmin.com")));
    }
    private boolean ticket(Uri u) {
        if (!u.toString().startsWith(GarminAccess.SERVICE)) return false;
        String t = u.getQueryParameter("ticket");
        if (t != null && t.startsWith("ST-")) finishWith(t);
        return true;
    }
    private void finishWith(String t) {
        if (done) return;
        done = true;
        setResult(RESULT_OK, new Intent().putExtra(TICKET, t));
        finish();
    }

    @Override
    public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }

    @Override
    protected void onDestroy() {
        web.removeCallbacks(slow);
        if (box != null) box.dismiss();
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
        WebStorage.getInstance().deleteOrigin("https://sso.garmin.com");
        web.clearCache(true);
        web.destroy();
        super.onDestroy();
    }
}
