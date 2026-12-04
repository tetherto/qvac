package org.qvac.example.piper;

import android.app.Activity;
import android.media.MediaPlayer;
import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Synthesizes one phonemized greeting with the QVAC engine and plays the completed WAV. */
public final class SpeechActivity extends Activity {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private int generation;
    static { System.loadLibrary("piper_example"); }
    private native long openWorker(String[] arguments);
    private native int waitForWorker(long handle);
    private native void stopWorker(long handle);
    private native void closeWorker(long handle);
    private long worker;
    private MediaPlayer player;
    private File playingFile;
    private TextView status;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        status = new TextView(this);
        Button speak = new Button(this);
        speak.setText("Speak hello");
        speak.setOnClickListener(v -> synthesize());
        Button stop = new Button(this);
        stop.setText("Stop");
        stop.setOnClickListener(v -> { cancel(); status.setText("Stopped"); });
        layout.addView(speak);
        layout.addView(stop);
        layout.addView(status);
        setContentView(layout);
        File dir = getExternalFilesDir(null);
        status.setText(dir != null && new File(dir, "voice.onnx").isFile() ? "Ready" : "Copy the voice files as described in the README.");
    }

    private synchronized void cancel() {
        ++generation;
        if (worker != 0) stopWorker(worker);
        if (player != null) { player.release(); player = null; }
        if (playingFile != null) { playingFile.delete(); playingFile = null; }
    }

    private void synthesize() {
        cancel();
        final int id = generation;
        final File voiceDir = getExternalFilesDir(null);
        if (voiceDir == null || !new File(voiceDir, "voice.onnx.json").isFile() || !new File(voiceDir, "voice.onnx").isFile()) {
            status.setText("Copy voice.onnx and voice.onnx.json to the example’s files directory first.");
            return;
        }
        status.setText("Synthesizing…");
        executor.execute(() -> {
            File temporary = null;
            try {
                synchronized (this) { if (generation != id) return; }
                temporary = File.createTempFile("speech-", ".wav", getCacheDir());
                final File wav = temporary;
                long handle = openWorker(new String[] { "bare", "speak.bundle",
                        new File(voiceDir, "voice.onnx").getPath(), new File(voiceDir, "voice.onnx.json").getPath(), wav.getPath() });
                if (handle == 0) throw new IOException("Could not start the speech worker");
                int exit;
                try {
                    synchronized (this) {
                        worker = handle;
                        if (generation != id) stopWorker(handle);
                    }
                    exit = waitForWorker(handle);
                } finally {
                    synchronized (this) { worker = 0; }
                    closeWorker(handle);
                }
                if (exit != 0 || wav.length() <= 44) throw new IOException("The speech worker failed (exit " + exit + ")");
                runOnUiThread(() -> play(id, wav));
            } catch (Exception e) {
                if (temporary != null) temporary.delete();
                runOnUiThread(() -> { if (generation == id) status.setText(e.getMessage()); });
            }
        });
    }

    private void play(int id, File wav) {
        if (generation != id) { wav.delete(); return; }
        try {
            playingFile = wav;
            player = new MediaPlayer();
            player.setDataSource(wav.getPath());
            player.setOnPreparedListener(p -> { if (generation == id && player == p) { p.start(); status.setText("Playing"); } });
            player.setOnCompletionListener(p -> { if (generation == id && player == p) { cancel(); status.setText("Finished"); } });
            player.setOnErrorListener((p, what, extra) -> { if (generation == id && player == p) { cancel(); status.setText("Playback failed"); } return true; });
            player.prepareAsync();
        } catch (IOException e) { cancel(); status.setText(e.getMessage()); }
    }

    @Override protected void onStop() { cancel(); status.setText("Stopped"); super.onStop(); }
    @Override protected void onDestroy() { executor.shutdownNow(); super.onDestroy(); }
}
