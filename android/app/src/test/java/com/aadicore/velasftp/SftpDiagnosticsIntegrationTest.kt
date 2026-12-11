package com.aadicore.velasftp

import org.apache.sshd.client.SshClient
import org.apache.sshd.client.keyverifier.AcceptAllServerKeyVerifier
import org.apache.sshd.common.file.virtualfs.VirtualFileSystemFactory
import org.apache.sshd.common.keyprovider.KeyPairProvider
import org.apache.sshd.server.SshServer
import org.apache.sshd.server.auth.password.PasswordAuthenticator
import org.apache.sshd.sftp.client.SftpClient
import org.apache.sshd.sftp.client.SftpClientFactory
import org.apache.sshd.sftp.server.SftpSubsystemFactory
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.file.Files
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.util.EnumSet

class SftpDiagnosticsIntegrationTest {

    @Test
    fun apacheSshdServerAndClientStreamOver50MbWithSha256Match() {
        val tempRoot = Files.createTempDirectory("vela-sftp-test-").toFile()
        val serverDir = File(tempRoot, "server-root").apply { mkdirs() }
        val clientFile = File(tempRoot, "vela-diag-55mb.bin")

        val kpg = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }
        val hostPair = kpg.generateKeyPair()

        val server = SshServer.setUpDefaultServer().apply {
            host = "127.0.0.1"
            port = 0
            keyPairProvider = KeyPairProvider.wrap(listOf(hostPair))
            passwordAuthenticator = PasswordAuthenticator { user, pass, _ ->
                user == "vela-diag" && pass == "diag-token-2222"
            }
            subsystemFactories = listOf(SftpSubsystemFactory.Builder().build())
            fileSystemFactory = VirtualFileSystemFactory(serverDir.toPath())
        }

        val client = SshClient.setUpDefaultClient().apply {
            serverKeyVerifier = AcceptAllServerKeyVerifier.INSTANCE
        }

        try {
            // Generate 55 MB (> 50 MB) deterministic file and record SHA-256
            val totalBytes = 55L * 1024L * 1024L
            val block = ByteArray(64 * 1024) { idx -> ((idx * 31 + 17) and 0xFF).toByte() }
            val expectedDigest = MessageDigest.getInstance("SHA-256")
            FileOutputStream(clientFile).use { out ->
                var written = 0L
                while (written < totalBytes) {
                    val toWrite = minOf(block.size.toLong(), totalBytes - written).toInt()
                    val seq = (written ushr 16).toInt()
                    block[0] = (seq and 0xFF).toByte()
                    block[1] = ((seq ushr 8) and 0xFF).toByte()
                    out.write(block, 0, toWrite)
                    expectedDigest.update(block, 0, toWrite)
                    written += toWrite
                }
            }
            val expectedSha = expectedDigest.digest()

            server.start()
            assertTrue(server.isStarted)
            assertTrue(server.port > 0)

            client.start()
            val session = client.connect("vela-diag", "127.0.0.1", server.port)
                .verify(10_000L)
                .session
            session.use { s ->
                s.addPasswordIdentity("diag-token-2222")
                s.auth().verify(10_000L)

                SftpClientFactory.instance().createSftpClient(s).use { sftp ->
                    sftp.mkdir("VelaDrops")
                    val remotePath = "VelaDrops/vela-diag-55mb.bin"
                    val buf = ByteArray(64 * 1024)
                    BufferedInputStream(FileInputStream(clientFile), 64 * 1024).use { input ->
                        sftp.write(
                            remotePath,
                            EnumSet.of(
                                SftpClient.OpenMode.Write,
                                SftpClient.OpenMode.Create,
                                SftpClient.OpenMode.Truncate,
                            ),
                        ).use { remoteOut ->
                            while (true) {
                                val read = input.read(buf)
                                if (read < 0) break
                                if (read == 0) continue
                                remoteOut.write(buf, 0, read)
                            }
                            remoteOut.flush()
                        }
                    }

                    val stat = sftp.stat(remotePath)
                    assertEquals(totalBytes, stat.size)
                }
            }

            val receivedFile = File(serverDir, "VelaDrops/vela-diag-55mb.bin")
            assertTrue(receivedFile.exists())
            assertEquals(totalBytes, receivedFile.length())

            val actualDigest = MessageDigest.getInstance("SHA-256")
            FileInputStream(receivedFile).use { input ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buf)
                    if (read < 0) break
                    actualDigest.update(buf, 0, read)
                }
            }
            assertArrayEquals(expectedSha, actualDigest.digest())
        } finally {
            runCatching { client.stop() }
            runCatching { server.stop(true) }
            tempRoot.deleteRecursively()
        }
    }
}
