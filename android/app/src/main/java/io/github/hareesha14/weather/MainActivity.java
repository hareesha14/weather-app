package io.github.hareesha14.weather;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(RecorderPlugin.class); // the app's own session recorder, registered before super.onCreate
        registerPlugin(StormWatchPlugin.class); // background storm checks
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // Back gesture (edge swipe) and back button: let the app close what is open or go to the previous
        // screen first. Only when it has nothing to go back to does the phone leave the app as usual.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv == null) { leave(); return; }
                wv.evaluateJavascript("(function(){try{return window.wxBack&&window.wxBack()?'y':'n'}catch(e){return 'n'}})()", value -> {
                    if (!"\"y\"".equals(value)) leave();
                });
            }

            private void leave() {
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }
}
