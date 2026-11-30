package com.syedtechdeveloper.faceswap;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;
import java.util.HashMap;
import java.util.UUID;

/** Saves a PNG into the phone gallery (Pictures/FaceSwapAI) using MediaStore. No storage permission needed on Android 10+. */
@CapacitorPlugin(name = "GallerySaver")
public class GallerySaverPlugin extends Plugin {

    @PluginMethod
    public void saveImage(PluginCall call) {
        String b64 = call.getString("data");
        String name = call.getString("name", "FaceSwapAI.png");
        if (b64 == null || b64.isEmpty()) { call.reject("No image data"); return; }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { call.reject("Direct gallery save needs Android 10+. Use Share."); return; }
        try {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            v.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
            v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/FaceSwapAI");
            v.put(MediaStore.Images.Media.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
            if (uri == null) { call.reject("Could not create gallery entry"); return; }
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) { resolver.delete(uri, null, null); call.reject("Could not open gallery file"); return; }
                out.write(bytes);
            } catch (Exception e) {
                resolver.delete(uri, null, null);
                call.reject("Write failed: " + e.getMessage());
                return;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.Images.Media.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Save failed: " + e.getMessage());
        }
    }

    // ---- video: written in chunks (begin -> append ... -> finish) so large files never pass the bridge in one piece ----
    private static class Pending { Uri uri; OutputStream out; }
    private final HashMap<String, Pending> pending = new HashMap<>();

    @PluginMethod
    public void beginVideo(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { call.reject("Direct gallery save needs Android 10+. Use Share."); return; }
        String name = call.getString("name", "FaceMaskAI.mp4");
        String mime = call.getString("mime", "video/mp4");
        try {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.Video.Media.DISPLAY_NAME, name);
            v.put(MediaStore.Video.Media.MIME_TYPE, mime);
            v.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/FaceMaskAI");
            v.put(MediaStore.Video.Media.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
            if (uri == null) { call.reject("Could not create gallery entry"); return; }
            Pending p = new Pending(); p.uri = uri; p.out = resolver.openOutputStream(uri);
            if (p.out == null) { resolver.delete(uri, null, null); call.reject("Could not open gallery file"); return; }
            String id = UUID.randomUUID().toString(); pending.put(id, p);
            JSObject ret = new JSObject(); ret.put("id", id); call.resolve(ret);
        } catch (Exception e) { call.reject("Save failed: " + e.getMessage()); }
    }

    @PluginMethod
    public void appendVideo(PluginCall call) {
        Pending p = pending.get(call.getString("id", ""));
        if (p == null) { call.reject("Unknown save id"); return; }
        try { p.out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT)); call.resolve(); }
        catch (Exception e) { abort(p); pending.remove(call.getString("id", "")); call.reject("Write failed: " + e.getMessage()); }
    }

    @PluginMethod
    public void finishVideo(PluginCall call) {
        String id = call.getString("id", ""); Pending p = pending.remove(id);
        if (p == null) { call.reject("Unknown save id"); return; }
        try {
            p.out.close();
            ContentValues done = new ContentValues(); done.put(MediaStore.Video.Media.IS_PENDING, 0);
            getContext().getContentResolver().update(p.uri, done, null, null);
            JSObject ret = new JSObject(); ret.put("uri", p.uri.toString()); call.resolve(ret);
        } catch (Exception e) { abort(p); call.reject("Save failed: " + e.getMessage()); }
    }

    private void abort(Pending p) {
        try { p.out.close(); } catch (Exception ignored) {}
        try { getContext().getContentResolver().delete(p.uri, null, null); } catch (Exception ignored) {}
    }
}
