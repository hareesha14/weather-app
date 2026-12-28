package io.github.hareesha14.weather;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(RecorderPlugin.class); // the app's own session recorder, registered before super.onCreate
        registerPlugin(StormWatchPlugin.class); // background storm checks
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
