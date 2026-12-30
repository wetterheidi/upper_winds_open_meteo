package com.wetterheidi.dzmaster;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Meldet der MainActivity, ob Live-Tracking läuft. Nur dann hält sie im Hintergrund die CPU wach.
 * Aufruf aus liveTrackingManager.js.
 */
@CapacitorPlugin(name = "TrackingWakeLock")
public class TrackingWakeLockPlugin extends Plugin {

    @PluginMethod
    public void setActive(PluginCall call) {
        boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
        getActivity().runOnUiThread(() -> {
            ((MainActivity) getActivity()).setTrackingActive(active);
            call.resolve();
        });
    }
}
