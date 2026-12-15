package com.gm.avisos;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/** Corre cuando el teléfono tiene internet. Avisa UNA vez si sigue habiendo algo sin enviar. */
public class AvisoInternetWorker extends Worker {

    private static final String CANAL = "gm_envios";
    private static final int ID = 7301;
    private static final long ESPERA_MS = 45_000;

    public AvisoInternetWorker(@NonNull Context ctx, @NonNull WorkerParameters p) {
        super(ctx, p);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        if (!toca(ctx)) return Result.success();
        // App en segundo plano pero viva: lo más probable es que lo esté mandando sola
        if (GmAvisosPlugin.viva) {
            try {
                Thread.sleep(ESPERA_MS);
            } catch (InterruptedException e) {
                return Result.success();
            }
            // Se volvió a cortar (señal intermitente) o ya se envió todo
            if (isStopped() || !toca(ctx)) return Result.success();
        }
        SharedPreferences p = GmAvisosPlugin.prefs(ctx);
        if (avisar(ctx, p.getString("titulo", "Volvió internet"), p.getString("texto", ""))) p.edit().putBoolean("avisado", true).apply();
        return Result.success();
    }

    /** Hay algo pendiente, la app no está a la vista y todavía no se avisó desde que se usó. */
    private static boolean toca(Context ctx) {
        SharedPreferences p = GmAvisosPlugin.prefs(ctx);
        return p.getString("texto", null) != null && !p.getBoolean("avisado", false) && !GmAvisosPlugin.enPrimerPlano;
    }

    static void sacar(Context ctx) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(ID);
    }

    private static boolean avisar(Context ctx, String titulo, String texto) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        Intent abrir = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (nm == null || abrir == null || !nm.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CANAL) == null) {
            NotificationChannel c = new NotificationChannel(CANAL, "Pedidos sin enviar", NotificationManager.IMPORTANCE_HIGH);
            c.setDescription("Avisa cuando vuelve internet y quedó algo sin enviar");
            nm.createNotificationChannel(c);
        }
        abrir.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(GmAvisosPlugin.EXTRA, true);
        PendingIntent toque = PendingIntent.getActivity(ctx, ID, abrir, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? new Notification.Builder(ctx, CANAL) : new Notification.Builder(ctx);
        nm.notify(ID, b.setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(titulo)
            .setContentText(texto)
            .setStyle(new Notification.BigTextStyle().bigText(texto))
            .setCategory(Notification.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(toque)
            .build());
        return true;
    }
}
