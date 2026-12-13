package com.datouy.xyzwgame;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Locale;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * AES-GCM storage backed by Android Keystore.
 *
 * Files contain only a versioned IV and ciphertext. The cleartext never leaves
 * this class and the key is non-exportable. Each logical store name is also
 * authenticated as GCM additional data so one encrypted file cannot be
 * swapped for another.
 */
final class VaultCipher {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "xyzw-native-vault-aes-v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String FORMAT = "v1";
    private static final int GCM_TAG_BITS = 128;
    private static final int IV_BYTES = 12;
    private static final int MAX_FILE_BYTES = 96 * 1024 * 1024;
    private static final Object FILE_LOCK = new Object();

    private VaultCipher() {
    }

    static boolean available() {
        try {
            secretKey();
            return true;
        } catch (GeneralSecurityException | IOException error) {
            return false;
        }
    }

    static boolean exists(Context context, String name) {
        try {
            return file(context, name).isFile();
        } catch (IOException error) {
            return false;
        }
    }

    static String read(Context context, String name) throws GeneralSecurityException, IOException {
        synchronized (FILE_LOCK) {
            File source = file(context, name);
            if (!source.isFile()) return null;
            if (source.length() > MAX_FILE_BYTES) throw new IOException("加密仓库文件过大");
            byte[] encoded = readAll(source);
            if (encoded.length == 0) return null;
            String blob = new String(encoded, StandardCharsets.US_ASCII);
            String[] parts = blob.split("\\|", -1);
            if (parts.length != 3 || !FORMAT.equals(parts[0])) throw new IOException("加密仓库格式不受支持");
            byte[] iv = Base64.decode(parts[1], Base64.NO_WRAP);
            byte[] ciphertext = Base64.decode(parts[2], Base64.NO_WRAP);
            if (iv.length != IV_BYTES) throw new IOException("加密仓库 IV 无效");

            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(GCM_TAG_BITS, iv));
            cipher.updateAAD(additionalData(name));
            return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        }
    }

    static void write(Context context, String name, String plaintext)
            throws GeneralSecurityException, IOException {
        synchronized (FILE_LOCK) {
            if (plaintext == null) throw new IOException("加密仓库内容为空");
            byte[] cleartext = plaintext.getBytes(StandardCharsets.UTF_8);
            if (cleartext.length > MAX_FILE_BYTES) throw new IOException("加密仓库内容过大");

            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, secretKey());
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length != IV_BYTES) {
                throw new GeneralSecurityException("加密仓库 IV 无效");
            }
            cipher.updateAAD(additionalData(name));
            byte[] ciphertext = cipher.doFinal(cleartext);
            String blob = FORMAT + "|"
                    + Base64.encodeToString(iv, Base64.NO_WRAP) + "|"
                    + Base64.encodeToString(ciphertext, Base64.NO_WRAP);

            File destination = file(context, name);
            File parent = destination.getParentFile();
            if (parent == null || (!parent.isDirectory() && !parent.mkdirs())) {
                throw new IOException("无法创建加密仓库目录");
            }
            File temporary = new File(parent, destination.getName() + ".tmp");
            try (FileOutputStream output = new FileOutputStream(temporary, false)) {
                output.write(blob.getBytes(StandardCharsets.US_ASCII));
                output.flush();
                output.getFD().sync();
            }
            // Android's underlying Linux file system normally replaces the
            // destination on rename. Keep the old file until that succeeds.
            if (!temporary.renameTo(destination)) {
                if (destination.exists() && !destination.delete()) {
                    throw new IOException("无法替换加密仓库文件");
                }
                if (!temporary.renameTo(destination)) throw new IOException("无法提交加密仓库文件");
            }
        }
    }

    static void remove(Context context, String name) {
        synchronized (FILE_LOCK) {
            File source;
            try {
                source = file(context, name);
            } catch (IOException error) {
                throw new IllegalArgumentException(error.getMessage(), error);
            }
            if (source.exists()) source.delete();
            File temporary = new File(source.getParentFile(), source.getName() + ".tmp");
            if (temporary.exists()) temporary.delete();
        }
    }

    /** Preserve an unreadable vault file for diagnostics and free the active path. */
    static void quarantine(Context context, String name) throws IOException {
        synchronized (FILE_LOCK) {
            File source = file(context, name);
            if (!source.exists()) return;
            File destination = new File(
                    source.getParentFile(),
                    source.getName() + ".invalid-" + System.currentTimeMillis());
            if (!source.renameTo(destination)) {
                throw new IOException("无法隔离损坏的加密仓库");
            }
        }
    }

    static String normalizeName(String name) throws IOException {
        String value = String.valueOf(name == null ? "" : name).trim().toLowerCase(Locale.ROOT);
        if (value.isEmpty() || value.length() > 80 || !value.matches("[a-z0-9._-]+")) {
            throw new IOException("加密仓库名称无效");
        }
        return value;
    }

    private static File file(Context context, String name) throws IOException {
        File directory = new File(context.getFilesDir(), "xyzw-vault");
        return new File(directory, normalizeName(name) + ".vault");
    }

    private static byte[] additionalData(String name) throws IOException {
        return ("xyzw:" + normalizeName(name)).getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] readAll(File source) throws IOException {
        try (FileInputStream input = new FileInputStream(source)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[16 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return output.toByteArray();
        }
    }

    private static SecretKey secretKey() throws GeneralSecurityException, IOException {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);
        KeyStore.Entry existing = keyStore.getEntry(KEY_ALIAS, null);
        if (existing instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) existing).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }
}
