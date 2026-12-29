package app.airlift;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Connexion sur la page officielle de Garmin. L'appli n'y injecte rien et ne lit aucun champ : elle attend seulement
 * le ticket à usage unique que Garmin remet à la fin. Captures d'écran bloquées, cookies effacés en sortant.
 */
public class GarminLoginActivity extends Activity {
    static final String TICKET = "ticket";
    private static final Pattern ST = Pattern.compile("\"(ST-[A-Za-z0-9._-]{8,200})\"");
    private static final int DARK = 0xFF121212;
    private WebView web;
    private TextView bar;
    private boolean done;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackgroundColor(DARK);
        box.setFitsSystemWindows(true);
        bar = new TextView(this);
        bar.setTextColor(0xFFEEF3FB);
        bar.setBackgroundColor(0xFF1B2A41);
        bar.setTextSize(14);
        bar.setGravity(Gravity.CENTER);
        int p = Math.round(10 * getResources().getDisplayMetrics().density);
        bar.setPadding(p, p, p, p);
        box.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        web = new WebView(this);
        web.setBackgroundColor(DARK); // page Garmin en thème sombre, au fond transparent
        box.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(box);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        // crochet prévu par la page Garmin pour les applications : elle y annonce la fin de la connexion
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void handleEvent(String json) {
                Matcher m = ST.matcher(String.valueOf(json));
                if (!m.find()) return;
                String t = m.group(1);
                runOnUiThread(() -> { if (garmin(Uri.parse(String.valueOf(web.getUrl())))) finishWith(t); });
            }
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
                if (!garmin(u)) { v.stopLoading(); bar.setText("Site inconnu bloqué. Reviens en arrière."); return; }
                bar.setText("Page officielle de Garmin : " + u.getHost());
            }
        });
        web.loadUrl(BuildConfig.GARMIN_SSO + "?clientId=GCM_ANDROID_DARK&service=" + Uri.encode(GarminAccess.SERVICE));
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
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
        WebStorage.getInstance().deleteOrigin("https://sso.garmin.com");
        web.clearCache(true);
        web.destroy();
        super.onDestroy();
    }
}
