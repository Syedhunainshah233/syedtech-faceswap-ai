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
}
