package ai.minepilot.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Stores an NVIDIA API key encrypted with a non-exportable Android Keystore AES key. */
final class NvidiaApiKeyStore {
    private static final String ALIAS = "minepilot.nvidia.api.v1";
    private static AtomicFile file(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "nvidia-api-key"));
    }

    static boolean configured(Context context) {
        return file(context).getBaseFile().exists();
    }

    static synchronized void forget(Context context) {
        file(context).delete();
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            store.deleteEntry(ALIAS);
        } catch (Exception ignored) {
            // The encrypted key file is already removed.
        }
    }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance("AES", "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    static synchronized void save(Context context, String apiKey) throws Exception {
        if (apiKey == null) throw new IllegalArgumentException("API key is empty");
        String normalized = apiKey.trim();
        byte[] plain = normalized.getBytes(StandardCharsets.UTF_8);
        if (plain.length < 20 || plain.length > 512)
            throw new IllegalArgumentException("API key length is invalid");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] iv = cipher.getIV();
        if (iv.length != 12) throw new IllegalStateException("Unexpected AES-GCM nonce length");
        byte[] sealed = cipher.doFinal(plain);
        AtomicFile target = file(context);
        FileOutputStream output = target.startWrite();
        try {
            output.write(iv);
            output.write(sealed);
            target.finishWrite(output);
        } catch (Exception failure) {
            target.failWrite(output);
            throw failure;
        } finally {
            Arrays.fill(plain, (byte) 0);
            Arrays.fill(sealed, (byte) 0);
        }
    }

    static synchronized String read(Context context) throws Exception {
        byte[] sealed = file(context).readFully();
        if (sealed.length <= 12 || sealed.length > 1024)
            throw new IllegalStateException("Stored NVIDIA key is invalid");
        SecretKey key = key(false);
        if (key == null) throw new IllegalStateException("NVIDIA key encryption key is unavailable");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key,
                new GCMParameterSpec(128, Arrays.copyOf(sealed, 12)));
        byte[] plain = cipher.doFinal(sealed, 12, sealed.length - 12);
        try {
            String value = new String(plain, StandardCharsets.UTF_8).trim();
            if (value.length() < 20 || value.length() > 512)
                throw new IllegalStateException("Stored NVIDIA key is invalid");
            return value;
        } finally {
            Arrays.fill(plain, (byte) 0);
            Arrays.fill(sealed, (byte) 0);
        }
    }
}
