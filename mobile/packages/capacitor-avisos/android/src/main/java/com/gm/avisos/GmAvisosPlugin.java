package com.gm.avisos;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.TimeUnit;

/**
 * "Volvió internet. Tocá para enviar 12 pedidos" con la app cerrada o en segundo plano
 * (MOBILE.md → "Aviso de que volvió internet"). Sin Firebase: WorkManager espera la conexión.
 *
 * - programar({titulo, texto}): quedó algo sin enviar. Se puede llamar las veces que haga
 *   falta: hay UN solo trabajo y el texto es siempre el último.
 * - cancelar(): ya no queda nada; borra también la notificación si estaba.
 * - abiertaPorAviso(): true (una vez) si el vendedor entró tocando la notificación.
 *
 * No se repite: avisa una vez y recién vuelve a avisar después de que se abra la app.
 */
@CapacitorPlugin(name = "GmAvisos")
public class GmAvisosPlugin extends Plugin {

    static final String PREFS = "gm.avisos";
    static final String TRABAJO = "gm-aviso-internet";
    static final String EXTRA = "gm_aviso_internet";

    /** La app está a la vista (proceso vivo y en primer plano): no se avisa. */
    static volatile boolean enPrimerPlano = false;
    /** El proceso de la app está vivo: puede estar enviando sola. */
    static volatile boolean viva = false;
    private boolean porAviso = false;

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    @Override
    public void load() {
        viva = true;
        enPrimerPlano = true;
        mirarIntent(getActivity() != null ? getActivity().getIntent() : null);
    }

    @Override
    protected void handleOnResume() {
        enPrimerPlano = true;
        // Abrió la app: el próximo corte puede volver a avisar, y la notificación vieja sobra
        prefs(getContext()).edit().putBoolean("avisado", false).apply();
        AvisoInternetWorker.sacar(getContext());
    }

    @Override
    protected void handleOnPause() {
        enPrimerPlano = false;
        // Si quedó algo y el trabajo ya había terminado, vuelve a esperar
        if (prefs(getContext()).getString("texto", null) != null) encolar(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        enPrimerPlano = false;
        viva = false;
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        mirarIntent(intent);
    }

    private void mirarIntent(Intent i) {
        if (i != null && i.getBooleanExtra(EXTRA, false)) {
            porAviso = true;
            i.removeExtra(EXTRA);
            notifyListeners("abiertaPorAviso", new JSObject(), true);
        }
    }

    static void encolar(Context ctx) {
        OneTimeWorkRequest r = new OneTimeWorkRequest.Builder(AvisoInternetWorker.class)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            // Con señal y la app recién cerrada, primero se le da tiempo a salir sola
            .setInitialDelay(60, TimeUnit.SECONDS)
            .build();
        WorkManager.getInstance(ctx).enqueueUniqueWork(TRABAJO, ExistingWorkPolicy.KEEP, r);
    }

    @PluginMethod
    public void programar(PluginCall call) {
        prefs(getContext()).edit().putString("titulo", call.getString("titulo", "Volvió internet")).putString("texto", call.getString("texto", "Tocá para enviar lo que quedó pendiente")).apply();
        encolar(getContext());
        call.resolve();
    }

    @PluginMethod
    public void cancelar(PluginCall call) {
        prefs(getContext()).edit().remove("texto").remove("titulo").apply();
        WorkManager.getInstance(getContext()).cancelUniqueWork(TRABAJO);
        AvisoInternetWorker.sacar(getContext());
        call.resolve();
    }

    @PluginMethod
    public void abiertaPorAviso(PluginCall call) {
        JSObject r = new JSObject();
        r.put("valor", porAviso);
        porAviso = false;
        call.resolve(r);
    }
}
