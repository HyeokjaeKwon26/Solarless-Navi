package com.solaris.nav;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Bounded validation exports. This class never writes to the trip database. */
final class ValidationZip {
    static final int MAX = 9 * 1024 * 1024;
    private static final int BUFFER = 16384;
    private static final String PREFIX = "validation-";
    final byte[] bytes;
    final String digest;

    ValidationZip(byte[] bytes) throws IOException {
        int n = bytes.length;
        // FieldEvidence emits four deflated entries, no comment, no ZIP64.
        if (n < 22 || n > MAX || bytes[n-22] != 'P' || bytes[n-21] != 'K'
                || bytes[n-20] != 5 || bytes[n-19] != 6 || bytes[n-12] != 4) {
            throw new IOException("Invalid ZIP footer");
        }
        Set<String> required = new HashSet<>(Arrays.asList("session.json", "samples.json", "routes.json", "timeline.csv"));
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            byte[] chunk = new byte[BUFFER];
            ZipEntry entry;
            int remaining = 64 * 1024 * 1024;
            while ((entry = zip.getNextEntry()) != null) {
                if (!required.remove(entry.getName())) throw new IOException("Unknown entry");
                int length = 0, count;
                while ((count = zip.read(chunk)) != -1) {
                    remaining -= count;
                    if (count == 0 || remaining < 0) throw new IOException("Oversized ZIP");
                    length += count;
                }
                if (length == 0) throw new IOException("Empty entry");
            }
        }
        if (!required.isEmpty()) throw new IOException("Missing entry");
        this.bytes = bytes;
        this.digest = hex(sha256().digest(bytes));
    }

    private static MessageDigest sha256() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
    }

    private static String hex(byte[] data) {
        StringBuilder result = new StringBuilder();
        for (byte b : data) result.append(Integer.toHexString((b & 255) + 256).substring(1));
        return result.toString();
    }

    interface Destination {
        OutputStream write() throws IOException;
        InputStream read() throws IOException;
        void publish() throws IOException;
        void discardPending();
    }

    // A provider can acknowledge a write yet leave a zero-length or incomplete file.
    // Reopen the destination after close, then and only then expose a pending download.
    void save(Destination target) throws IOException {
        boolean complete = false;
        try {
            try (OutputStream out = target.write()) {
                if (out == null) throw new IOException("No output stream");
                out.write(bytes);
                out.flush();
            }
            try (InputStream in = target.read()) {
                if (in == null) throw new IOException("No input stream");
                byte[] chunk = new byte[BUFFER];
                int offset = 0;
                while (offset < bytes.length) {
                    int n = in.read(chunk, 0, Math.min(chunk.length, bytes.length - offset));
                    if (n <= 0) throw new IOException("Incomplete ZIP");
                    for (int i = 0; i < n; i++) {
                        if (chunk[i] != bytes[offset++]) throw new IOException("ZIP mismatch");
                    }
                }
                if (in.read() != -1) throw new IOException("Unexpected trailing data");
            }
            target.publish();
            complete = true;
        } finally {
            if (!complete) target.discardPending();
        }
    }

    // The document picker can outlive the Activity. Only a small, opaque file name
    // and checksum travel in saved state. The staging file lives in the app cache.
    File stage(File directory) throws IOException {
        File file = new File(directory, PREFIX + java.util.UUID.randomUUID() + ".zip");
        if (!file.createNewFile()) throw new IOException("Staging failed");
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
            out.getFD().sync();
        } catch (IOException e) {
            file.delete();
            throw e;
        }
        return file;
    }

    static File staged(File directory, String name) throws IOException {
        if (!name.matches("validation-[a-f0-9-]{36}[.]zip")) throw new IOException("Bad token");
        return new File(directory, name);
    }

    static ValidationZip restore(File file, String expected) throws IOException {
        long length = file.length();
        if (length <= 0 || length > MAX) throw new IOException("Staged ZIP unavailable");
        byte[] data = new byte[(int) length];
        try (java.io.DataInputStream input = new java.io.DataInputStream(new FileInputStream(file))) {
            input.readFully(data);
        }
        ValidationZip zip = new ValidationZip(data);
        if (!zip.digest.equals(expected)) throw new IOException("Staged ZIP changed");
        return zip;
    }

    static void cleanCache(File directory, long now) {
        File[] files = directory.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.getName().matches("validation-[a-f0-9-]{36}[.]zip") && now - file.lastModified() > 86400000L) file.delete();
        }
    }
}
