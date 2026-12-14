package com.solaris.nav;

import static org.junit.Assert.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.Random;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ValidationZipTest {
    @Rule public TemporaryFolder cache = new TemporaryFolder();

    private static byte[] archive(int size) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] payload = new byte[size];
        new Random(17).nextBytes(payload);
        try (ZipOutputStream out = new ZipOutputStream(bytes)) {
            for (String entry : new String[] {"session.json", "routes.json", "samples.json", "timeline.csv"}) {
                out.putNextEntry(new ZipEntry(entry));
                out.write(payload);
                out.closeEntry();
            }
        }
        return bytes.toByteArray();
    }

    private static final class Store implements ValidationZip.Destination {
        final String fault;
        boolean closed, published, discarded;
        byte[] stored;
        Store(String fault) { this.fault = fault; }

        public OutputStream write() throws IOException {
            if (fault.equals("denied")) throw new IOException();
            if (fault.equals("no-output")) return null;
            return new ByteArrayOutputStream() {
                @Override public void close() throws IOException {
                    super.close();
                    closed = true;
                    if (fault.equals("close")) throw new IOException();
                    stored = toByteArray();
                }
            };
        }
        public InputStream read() {
            assertTrue(closed);
            assertFalse(published);
            switch (fault) {
                case "no-input": return null;
                case "empty": stored = new byte[0]; break;
                case "partial": stored = Arrays.copyOf(stored, stored.length - 1); break;
                case "extra": stored = Arrays.copyOf(stored, stored.length + 1); break;
                case "corrupt": stored[stored.length / 2] ^= 1; break;
                default: break;
            }
            return new ByteArrayInputStream(stored);
        }
        public void publish() throws IOException {
            if (fault.equals("publish")) throw new IOException();
            published = true;
        }
        public void discardPending() { discarded = true; }
    }

    @Test public void neverPublishEmptyPartialCorruptOrUnreadableCopies() throws IOException {
        ValidationZip zip = new ValidationZip(archive(10000));
        for (String fault : new String[]{"no-output","denied","close","no-input","empty","partial","extra","corrupt","publish"}) {
            Store store = new Store(fault);
            assertThrows(fault, IOException.class, () -> zip.save(store));
            assertFalse(fault, store.published);
            assertTrue(fault, store.discarded);
        }
        Store retry = new Store("ok");
        zip.save(retry);
        assertTrue(retry.published);
        assertFalse(retry.discarded);
        assertArrayEquals(zip.bytes, retry.stored);
    }

    @Test public void pickerCanRestoreLargeZipByTokenAfterProcessDeath() throws IOException {
        ValidationZip zip = new ValidationZip(archive(350000));
        File folder = cache.getRoot();
        File staged = zip.stage(folder);
        assertTrue(staged.length() > 1024 * 1024);
        assertTrue(staged.getName().length() + zip.digest.length() < 160);
        File reopened = ValidationZip.staged(folder, staged.getName());
        assertArrayEquals(zip.bytes, ValidationZip.restore(reopened, zip.digest).bytes);
        assertThrows(IOException.class, () -> ValidationZip.restore(reopened, "invalid"));
        assertThrows(IOException.class, () -> ValidationZip.staged(folder, "../file.zip"));
        assertThrows(IOException.class, () -> ValidationZip.staged(folder, "user.zip"));
        File unrelated = cache.newFile("unrelated.zip");
        ValidationZip.cleanCache(folder, staged.lastModified() + 30000);
        assertTrue(staged.exists());
        ValidationZip.cleanCache(folder, staged.lastModified() + 86400001);
        assertFalse(staged.exists());
        assertTrue(unrelated.exists());
        assertThrows(IOException.class, () -> ValidationZip.restore(staged, zip.digest));
    }

    @Test public void rejectTruncationBeforeCreatingDestination() throws IOException {
        byte[] bytes = archive(60);
        assertThrows(IOException.class, () -> new ValidationZip(new byte[0]));
        assertThrows(IOException.class, () -> new ValidationZip(Arrays.copyOf(bytes, bytes.length-10)));
        bytes[52] ^= 42;
        assertThrows(IOException.class, () -> new ValidationZip(bytes));
    }
}
