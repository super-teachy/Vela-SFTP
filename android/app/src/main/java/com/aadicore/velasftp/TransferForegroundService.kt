package com.aadicore.velasftp

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.os.PowerManager
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.jcraft.jsch.ChannelSftp
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import com.jcraft.jsch.SftpProgressMonitor
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.apache.sshd.client.SshClient
import org.apache.sshd.client.keyverifier.AcceptAllServerKeyVerifier
import org.apache.sshd.common.NamedResource
import org.apache.sshd.common.config.keys.KeyUtils
import org.apache.sshd.common.config.keys.PublicKeyEntry
import org.apache.sshd.common.file.virtualfs.VirtualFileSystemFactory
import org.apache.sshd.common.keyprovider.KeyPairProvider
import org.apache.sshd.common.util.OsUtils
import org.apache.sshd.common.util.security.SecurityUtils
import org.apache.sshd.server.SshServer
import org.apache.sshd.server.auth.password.PasswordAuthenticator
import org.apache.sshd.server.auth.pubkey.PublickeyAuthenticator
import org.apache.sshd.server.keyprovider.SimpleGeneratorHostKeyProvider
import org.apache.sshd.server.session.ServerSession
import org.apache.sshd.sftp.client.SftpClient
import org.apache.sshd.sftp.client.SftpClientFactory
import org.apache.sshd.sftp.server.FileHandle
import org.apache.sshd.sftp.server.Handle
import org.apache.sshd.sftp.server.SftpEventListener
import org.apache.sshd.sftp.server.SftpSubsystemFactory
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.security.KeyPair
import java.security.MessageDigest
import java.security.PublicKey
import java.net.InetSocketAddress
import java.net.Socket
import java.util.EnumSet
import java.util.Locale
import java.util.Properties
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.roundToInt

/**
 * Foreground service (`dataSync`) that keeps active SFTP / P2P transfers and the optional
 * local Apache MINA SSHD SFTP server alive in the background with a persistent progress
 * notification, a partial CPU WakeLock, and a high-performance Wi-Fi lock.
 */
class TransferForegroundService : Service() {

    data class TransferProgressEvent(
        val transferId: String,
        val fileName: String,
        val bytesTransferred: Long,
        val totalBytes: Long,
        val speedMbps: Double,
        val direction: String,
        val completed: Boolean,
        val status: String = if (completed) "completed" else "transferring",
    )

    data class SftpTransferRequest(
        val transferId: String,
        val host: String,
        val port: Int,
        val username: String,
        val password: String?,
        val privateKey: String?,
        val passphrase: String?,
        val direction: String,
        val localPath: String?,
        val remotePath: String,
        val fileName: String?,
        val dataBase64: String?,
        val totalBytesHint: Long,
    )

    data class SftpTransferResult(
        val transferId: String,
        val fileName: String,
        val remotePath: String,
        val localPath: String,
        val bytesTransferred: Long,
        val totalBytes: Long,
        val averageSpeedMbps: Double,
        val durationMs: Long,
    )

    data class SftpBatchFileItem(
        val transferId: String,
        val uriOrPath: String,
        val fileName: String?,
        val relativePath: String?,
        val totalBytesHint: Long,
    )

    data class SftpBatchRequest(
        val batchId: String,
        val host: String,
        val port: Int,
        val username: String,
        val passwordOrKey: String?,
        val remoteDir: String,
        val files: List<SftpBatchFileItem>,
    )

    data class SftpBatchResult(
        val filesSent: Int,
        val totalBytesTransferred: Long,
        val averageSpeedMbps: Double,
        val durationMs: Long,
        val transferredFiles: List<SftpTransferResult>,
        val screenLockedDuringTransfer: Boolean = false,
        val wakeLockHeldDuringTransfer: Boolean = false,
        val wifiLockHeldDuringTransfer: Boolean = false,
        val foregroundServiceActive: Boolean = false,
    )

    data class ServiceHealthStatus(
        val running: Boolean,
        val foregroundActive: Boolean,
        val wakeLockHeld: Boolean,
        val wifiLockHeld: Boolean,
        val activeTransfers: Int,
        val sftpServerRunning: Boolean,
        val sftpServerPort: Int,
        val startedAtMs: Long,
    )

    data class SftpEndpointProbeResult(
        val host: String,
        val port: Int,
        val reachable: Boolean,
        val authenticated: Boolean,
        val sftpSubsystemOk: Boolean,
        val rttMs: Long,
        val fingerprint: String,
        val error: String? = null,
    )

    data class LocalSftpServerConfig(
        val port: Int,
        val username: String,
        val password: String,
        val rootDirectory: String?,
        val authorizedPublicKey: String? = null,
    )

    data class LocalSftpServerStatus(
        val running: Boolean,
        val port: Int,
        val username: String,
        val authToken: String,
        val rootDirectory: String,
        val fingerprint: String,
        val safTreeUri: String? = null,
    )

    fun interface ProgressListener {
        fun onTransferProgress(event: TransferProgressEvent)
    }

    private val lockGuard = Any()
    private val serverGuard = Any()
    private val activeTransfersCount = AtomicInteger(0)
    private val activeShareSessionsCount = AtomicInteger(0)
    private val activeTransferJobs = ConcurrentHashMap<String, Job>()
    private val serverHandleBytes = ConcurrentHashMap<String, AtomicLong>()
    private val serviceStartedAtMs = System.currentTimeMillis()

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var isForegroundActive = false

    private var sshServer: SshServer? = null
    private var serverUsername: String = DEFAULT_SERVER_USER
    private var serverAuthToken: String = ""
    private var serverRootPath: String = ""
    private var serverSafTreeUri: Uri? = null
    private var serverFingerprint: String = ""

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate() {
        super.onCreate()
        configureSshdForAndroid(applicationContext)
        createNotificationChannel()
        activeInstance = this
        pendingReadyDeferred?.complete(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopAllAndShutdown()
                return START_NOT_STICKY
            }
            ACTION_START, ACTION_UPDATE_PROGRESS, null -> {
                val title = intent?.getStringExtra(EXTRA_TITLE)
                    ?.takeIf { it.isNotBlank() }
                    ?: getString(R.string.app_name)
                val text = intent?.getStringExtra(EXTRA_TEXT)
                    ?.takeIf { it.isNotBlank() }
                    ?: DEFAULT_STATUS_TEXT
                val max = (intent?.getIntExtra(EXTRA_MAX, DEFAULT_MAX_PROGRESS) ?: DEFAULT_MAX_PROGRESS)
                    .coerceAtLeast(0)
                val rawProgress = intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0
                val progress = if (max > 0) rawProgress.coerceIn(0, max) else 0
                val indeterminate = intent?.getBooleanExtra(EXTRA_INDETERMINATE, true) ?: true

                showOrUpdateForegroundNotification(
                    title = title,
                    text = text,
                    progress = progress,
                    max = max,
                    indeterminate = indeterminate,
                )
                acquireLocks()
                activeInstance = this
                pendingReadyDeferred?.complete(this)
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        // Android 15+ enforces time limits on dataSync foreground services.
        stopAllAndShutdown()
    }

    override fun onDestroy() {
        activeInstance = null
        pendingReadyDeferred = null
        activeTransferJobs.values.forEach { it.cancel() }
        activeTransferJobs.clear()
        stopServerInternal()
        serviceScope.cancel()
        releaseLocks()
        if (isForegroundActive) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            isForegroundActive = false
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun showOrUpdateForegroundNotification(
        title: String,
        text: String,
        progress: Int,
        max: Int,
        indeterminate: Boolean,
    ) {
        val notification = buildNotification(
            title = title,
            text = text,
            progress = progress,
            max = max,
            indeterminate = indeterminate,
        )
        val foregroundServiceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        } else {
            0
        }

        if (!isForegroundActive) {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                foregroundServiceType,
            )
            isForegroundActive = true
        } else {
            val manager = getSystemService(NotificationManager::class.java)
            manager?.notify(NOTIFICATION_ID, notification)
        }
    }

    private fun stopAllAndShutdown() {
        activeTransferJobs.values.forEach { it.cancel() }
        activeTransferJobs.clear()
        activeTransfersCount.set(0)
        activeShareSessionsCount.set(0)
        stopServerInternal()
        releaseLocks()
        if (isForegroundActive) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            isForegroundActive = false
        }
        stopSelf()
    }

    private fun maybeIdleOrStop() {
        val runningServer = synchronized(serverGuard) { sshServer?.isStarted == true }
        if (activeTransfersCount.get() <= 0 && activeShareSessionsCount.get() <= 0) {
            if (runningServer) {
                val port = synchronized(serverGuard) { sshServer?.port ?: DEFAULT_SFTP_PORT }
                showOrUpdateForegroundNotification(
                    title = "Vela Local SFTP Server",
                    text = "Listening on port $port · $serverUsername",
                    progress = 0,
                    max = 0,
                    indeterminate = false,
                )
            } else {
                stopAllAndShutdown()
            }
        }
    }

    fun cancelSftpTransfer(transferId: String): Boolean {
        val job = activeTransferJobs[transferId] ?: return false
        job.cancel()
        return true
    }

    suspend fun executeSftpTransfer(request: SftpTransferRequest): SftpTransferResult {
        val deferred = serviceScope.async(Dispatchers.IO) {
            activeTransfersCount.incrementAndGet()
            acquireLocks()

            val resolvedFileName = request.fileName?.takeIf { it.isNotBlank() }
                ?: resolveFileNameFromPathOrUri(request.localPath)
                ?: File(request.remotePath).name.takeIf { it.isNotBlank() }
                ?: "transfer.bin"

            try {
                showOrUpdateForegroundNotification(
                    title = if (request.direction == "download") {
                        "Downloading $resolvedFileName"
                    } else {
                        "Uploading $resolvedFileName"
                    },
                    text = "Connecting to ${request.host}:${request.port}…",
                    progress = 0,
                    max = 100,
                    indeterminate = true,
                )

                val jsch = JSch()
                if (!request.privateKey.isNullOrBlank()) {
                    jsch.addIdentity(
                        "vela-sftp-identity",
                        request.privateKey.toByteArray(Charsets.UTF_8),
                        null,
                        request.passphrase?.toByteArray(Charsets.UTF_8),
                    )
                }

                val session: Session = jsch.getSession(request.username, request.host, request.port)
                if (!request.password.isNullOrEmpty()) {
                    session.setPassword(request.password.toByteArray(Charsets.UTF_8))
                }
                val config = Properties().apply {
                    put("StrictHostKeyChecking", "no")
                    put("PreferredAuthentications", "publickey,password,keyboard-interactive")
                    put("Compression", "none")
                }
                session.setConfig(config)
                session.timeout = 20_000
                session.connect(20_000)

                val channel = session.openChannel("sftp") as ChannelSftp
                channel.connect(15_000)

                val startedAtNs = System.nanoTime()
                var finalBytes = 0L
                var finalTotal = 0L
                var finalLocalPath = request.localPath ?: ""

                try {
                    if (request.direction == "download") {
                        val target = openDownloadTarget(
                            localPath = request.localPath,
                            fileName = resolvedFileName,
                        )
                        finalLocalPath = target.resolvedPath

                        val remoteAttrs = runCatching { channel.stat(request.remotePath) }.getOrNull()
                        val remoteTotal = (remoteAttrs?.size ?: request.totalBytesHint).coerceAtLeast(0L)
                        finalTotal = remoteTotal

                        val monitor = createProgressMonitor(
                            transferId = request.transferId,
                            fileName = resolvedFileName,
                            direction = "download",
                            totalHint = remoteTotal,
                            startedAtNs = startedAtNs,
                        ) { transferred, total ->
                            finalBytes = transferred
                            if (total > 0L) finalTotal = total
                        }

                        target.stream.use { output ->
                            channel.get(request.remotePath, output, monitor)
                            output.flush()
                        }
                        if (finalBytes == 0L) {
                            finalBytes = target.backingFile?.length()
                                ?: remoteTotal.takeIf { it > 0L }
                                ?: 0L
                        }
                        if (finalTotal <= 0L) {
                            finalTotal = finalBytes
                        }
                    } else {
                        ensureRemoteParentDirectories(channel, request.remotePath)

                        val source = openUploadSource(
                            localPath = request.localPath,
                            dataBase64 = request.dataBase64,
                            totalHint = request.totalBytesHint,
                        )
                        val uploadTotal = source.totalBytes.coerceAtLeast(0L)
                        finalTotal = uploadTotal
                        finalLocalPath = source.resolvedPath

                        val monitor = createProgressMonitor(
                            transferId = request.transferId,
                            fileName = resolvedFileName,
                            direction = "upload",
                            totalHint = uploadTotal,
                            startedAtNs = startedAtNs,
                        ) { transferred, total ->
                            finalBytes = transferred
                            if (total > 0L) finalTotal = total
                        }

                        source.stream.use { input ->
                            channel.put(input, request.remotePath, monitor, ChannelSftp.OVERWRITE)
                        }
                        if (finalBytes == 0L && uploadTotal > 0L) {
                            finalBytes = uploadTotal
                        }
                        if (finalTotal <= 0L) {
                            finalTotal = finalBytes
                        }
                    }

                    val elapsedMs = ((System.nanoTime() - startedAtNs) / 1_000_000L).coerceAtLeast(1L)
                    val avgMbps = computeSpeedMbps(finalBytes, elapsedMs)

                    emitProgress(
                        TransferProgressEvent(
                            transferId = request.transferId,
                            fileName = resolvedFileName,
                            bytesTransferred = finalBytes,
                            totalBytes = finalTotal,
                            speedMbps = avgMbps,
                            direction = request.direction,
                            completed = true,
                        ),
                    )

                    SftpTransferResult(
                        transferId = request.transferId,
                        fileName = resolvedFileName,
                        remotePath = request.remotePath,
                        localPath = finalLocalPath,
                        bytesTransferred = finalBytes,
                        totalBytes = finalTotal,
                        averageSpeedMbps = avgMbps,
                        durationMs = elapsedMs,
                    )
                } finally {
                    runCatching { channel.disconnect() }
                    runCatching { session.disconnect() }
                }
            } finally {
                activeTransferJobs.remove(request.transferId)
                activeTransfersCount.decrementAndGet()
                maybeIdleOrStop()
            }
        }
        activeTransferJobs[request.transferId] = deferred
        return deferred.await()
    }

    fun getServiceHealth(): ServiceHealthStatus {
        val serverStatus = getLocalSftpServerStatus()
        val (cpuHeld, netHeld) = synchronized(lockGuard) {
            (wakeLock?.isHeld == true) to (wifiLock?.isHeld == true)
        }

        return ServiceHealthStatus(
            running = activeInstance != null,
            foregroundActive = isForegroundActive,
            wakeLockHeld = cpuHeld,
            wifiLockHeld = netHeld,
            activeTransfers = activeTransfersCount.get(),
            sftpServerRunning = serverStatus.running,
            sftpServerPort = serverStatus.port,
            startedAtMs = serviceStartedAtMs,
        )
    }

    fun setActiveShareSessions(count: Int) {
        activeShareSessionsCount.set(count.coerceAtLeast(0))
        if (activeShareSessionsCount.get() > 0) {
            serviceScope.launch {
                showOrUpdateForegroundNotification(
                    title = "Vela SFTP — Active Transfer",
                    text = "Keeping ${activeShareSessionsCount.get()} active share(s) available",
                    progress = 0,
                    max = 0,
                    indeterminate = true,
                )
                acquireLocks()
            }
        } else {
            maybeIdleOrStop()
        }
    }

    suspend fun executeBatchSftpSend(request: SftpBatchRequest): SftpBatchResult {
        val deferred = serviceScope.async(Dispatchers.IO) {
            activeTransfersCount.incrementAndGet()
            acquireLocks()

            val powerManager = applicationContext.getSystemService(POWER_SERVICE) as? PowerManager
            val keyguardManager = applicationContext.getSystemService(KEYGUARD_SERVICE) as? KeyguardManager
            val screenLockedObserved = AtomicBoolean(
                (powerManager?.isInteractive == false) || (keyguardManager?.isKeyguardLocked == true),
            )
            val wakeLockObserved = AtomicBoolean(synchronized(lockGuard) { wakeLock?.isHeld == true })
            val wifiLockObserved = AtomicBoolean(synchronized(lockGuard) { wifiLock?.isHeld == true })
            val foregroundObserved = AtomicBoolean(isForegroundActive)

            val monitorJob = serviceScope.launch {
                while (isActive) {
                    if (powerManager?.isInteractive == false || keyguardManager?.isKeyguardLocked == true) {
                        screenLockedObserved.set(true)
                    }
                    synchronized(lockGuard) {
                        if (wakeLock?.isHeld == true) wakeLockObserved.set(true)
                        if (wifiLock?.isHeld == true) wifiLockObserved.set(true)
                    }
                    if (isForegroundActive) {
                        foregroundObserved.set(true)
                    }
                    delay(200L)
                }
            }

            val startedAtNs = System.nanoTime()
            val results = mutableListOf<SftpTransferResult>()
            var batchBytes = 0L

            configureSshdForAndroid(applicationContext)

            val client = SshClient.setUpDefaultClient().apply {
                serverKeyVerifier = AcceptAllServerKeyVerifier.INSTANCE
            }
            client.start()

            try {
                val firstFile = request.files.firstOrNull()?.fileName ?: "files"
                showOrUpdateForegroundNotification(
                    title = "Sending via SFTP (${request.files.size} file${if (request.files.size == 1) "" else "s"})",
                    text = "Connecting to ${request.host}:${request.port} ($firstFile)…",
                    progress = 0,
                    max = 100,
                    indeterminate = true,
                )
                if (isForegroundActive) {
                    foregroundObserved.set(true)
                }

                val session = client.connect(request.username, request.host, request.port)
                    .verify(15_000L)
                    .session

                try {
                    val credential = request.passwordOrKey?.trim().orEmpty()
                    if (credential.isNotEmpty()) {
                        if (looksLikePrivateKey(credential)) {
                            val loadedPairs = SecurityUtils.loadKeyPairIdentities(
                                null,
                                NamedResource.ofName("vela-client-key"),
                                ByteArrayInputStream(credential.toByteArray(Charsets.UTF_8)),
                                null,
                            )
                            var addedKey = false
                            for (kp in loadedPairs) {
                                session.addPublicKeyIdentity(kp)
                                addedKey = true
                            }
                            if (!addedKey) {
                                session.addPasswordIdentity(credential)
                            }
                        } else {
                            session.addPasswordIdentity(credential)
                        }
                    }

                    session.auth().verify(15_000L)

                    SftpClientFactory.instance().createSftpClient(session).use { sftp ->
                        val requestedDir = request.remoteDir.trim().ifEmpty { "VelaDrops" }.trimEnd('/')
                        var cleanRemoteBase = requestedDir
                        val dirReady = ensureRemoteDirWithSftpClient(sftp, cleanRemoteBase)
                        if (!dirReady && cleanRemoteBase.startsWith('/')) {
                            val relativeFallback = cleanRemoteBase.trimStart('/').ifEmpty { "VelaDrops" }
                            if (ensureRemoteDirWithSftpClient(sftp, relativeFallback)) {
                                cleanRemoteBase = relativeFallback
                            }
                        }

                        val buffer = ByteArray(64 * 1024)

                        for (fileItem in request.files) {
                            coroutineContext.ensureActive()

                            val resolvedName = fileItem.fileName?.takeIf { it.isNotBlank() }
                                ?: resolveFileNameFromPathOrUri(fileItem.uriOrPath)
                                ?: "transfer.bin"
                            val cleanRel = (fileItem.relativePath ?: resolvedName).trimStart('/')
                            val remotePath = if (cleanRemoteBase.isEmpty() || cleanRemoteBase == ".") {
                                cleanRel
                            } else {
                                "$cleanRemoteBase/$cleanRel".replace("//", "/")
                            }

                            val parentSlash = remotePath.lastIndexOf('/')
                            if (parentSlash > 0) {
                                ensureRemoteDirWithSftpClient(sftp, remotePath.substring(0, parentSlash))
                            }

                            val source = openUploadSource(
                                localPath = fileItem.uriOrPath,
                                dataBase64 = null,
                                totalHint = fileItem.totalBytesHint,
                            )
                            val fileTotal = source.totalBytes.coerceAtLeast(0L)
                            val fileStartNs = System.nanoTime()
                            var fileSent = 0L
                            var lastEmitNs = 0L

                            try {
                                source.stream.use { input ->
                                    sftp.write(
                                        remotePath,
                                        EnumSet.of(
                                            SftpClient.OpenMode.Write,
                                            SftpClient.OpenMode.Create,
                                            SftpClient.OpenMode.Truncate,
                                        ),
                                    ).use { remoteOut ->
                                        while (true) {
                                            coroutineContext.ensureActive()
                                            val read = input.read(buffer)
                                            if (read < 0) break
                                            if (read == 0) continue
                                            remoteOut.write(buffer, 0, read)
                                            fileSent += read
                                            val nowNs = System.nanoTime()
                                            if (nowNs - lastEmitNs >= PROGRESS_THROTTLE_NS) {
                                                lastEmitNs = nowNs
                                                val elapsedMs = ((nowNs - fileStartNs) / 1_000_000L).coerceAtLeast(1L)
                                                val speedMbps = computeSpeedMbps(fileSent, elapsedMs)
                                                val effectiveTotal = maxOf(fileTotal, fileSent)
                                                val pct = if (effectiveTotal > 0L) {
                                                    ((fileSent * 100.0) / effectiveTotal).roundToInt().coerceIn(0, 100)
                                                } else {
                                                    0
                                                }
                                                showOrUpdateForegroundNotification(
                                                    title = "Uploading $resolvedName",
                                                    text = "$pct% · ${String.format(Locale.US, "%.1f", speedMbps)} Mbps",
                                                    progress = pct,
                                                    max = DEFAULT_MAX_PROGRESS,
                                                    indeterminate = effectiveTotal <= 0L,
                                                )
                                                emitProgress(
                                                    TransferProgressEvent(
                                                        transferId = fileItem.transferId,
                                                        fileName = resolvedName,
                                                        bytesTransferred = fileSent,
                                                        totalBytes = effectiveTotal,
                                                        speedMbps = speedMbps,
                                                        direction = "upload",
                                                        completed = false,
                                                        status = "transferring",
                                                    ),
                                                )
                                            }
                                        }
                                        remoteOut.flush()
                                    }
                                }

                                val fileElapsedMs = ((System.nanoTime() - fileStartNs) / 1_000_000L).coerceAtLeast(1L)
                                val fileAvgMbps = computeSpeedMbps(fileSent, fileElapsedMs)
                                val finalTotal = maxOf(fileTotal, fileSent)
                                emitProgress(
                                    TransferProgressEvent(
                                        transferId = fileItem.transferId,
                                        fileName = resolvedName,
                                        bytesTransferred = fileSent,
                                        totalBytes = finalTotal,
                                        speedMbps = fileAvgMbps,
                                        direction = "upload",
                                        completed = true,
                                        status = "completed",
                                    ),
                                )
                                batchBytes += fileSent
                                results += SftpTransferResult(
                                    transferId = fileItem.transferId,
                                    fileName = resolvedName,
                                    remotePath = remotePath,
                                    localPath = source.resolvedPath,
                                    bytesTransferred = fileSent,
                                    totalBytes = finalTotal,
                                    averageSpeedMbps = fileAvgMbps,
                                    durationMs = fileElapsedMs,
                                )
                            } catch (err: Exception) {
                                emitProgress(
                                    TransferProgressEvent(
                                        transferId = fileItem.transferId,
                                        fileName = resolvedName,
                                        bytesTransferred = fileSent,
                                        totalBytes = maxOf(fileTotal, fileSent),
                                        speedMbps = 0.0,
                                        direction = "upload",
                                        completed = false,
                                        status = "failed",
                                    ),
                                )
                                throw err
                            }
                        }
                    }
                } finally {
                    runCatching { session.close(false) }
                }

                if (powerManager?.isInteractive == false || keyguardManager?.isKeyguardLocked == true) {
                    screenLockedObserved.set(true)
                }

                val totalMs = ((System.nanoTime() - startedAtNs) / 1_000_000L).coerceAtLeast(1L)
                SftpBatchResult(
                    filesSent = results.size,
                    totalBytesTransferred = batchBytes,
                    averageSpeedMbps = computeSpeedMbps(batchBytes, totalMs),
                    durationMs = totalMs,
                    transferredFiles = results,
                    screenLockedDuringTransfer = screenLockedObserved.get(),
                    wakeLockHeldDuringTransfer = wakeLockObserved.get(),
                    wifiLockHeldDuringTransfer = wifiLockObserved.get(),
                    foregroundServiceActive = foregroundObserved.get(),
                )
            } finally {
                monitorJob.cancel()
                runCatching { client.stop() }
                activeTransferJobs.remove(request.batchId)
                activeTransfersCount.decrementAndGet()
                maybeIdleOrStop()
            }
        }
        activeTransferJobs[request.batchId] = deferred
        return deferred.await()
    }

    suspend fun startLocalSftpServer(config: LocalSftpServerConfig): LocalSftpServerStatus {
        return serviceScope.async(Dispatchers.IO) {
            acquireLocks()
            synchronized(serverGuard) {
                val existing = sshServer
                if (existing != null && existing.isStarted) {
                    return@async LocalSftpServerStatus(
                        running = true,
                        port = existing.port,
                        username = serverUsername,
                        authToken = serverAuthToken,
                        rootDirectory = serverRootPath,
                        fingerprint = serverFingerprint,
                        safTreeUri = serverSafTreeUri?.toString(),
                    )
                }

                // Android lacks a writable user.home property by default and SSHD 2.12.1's
                // OsUtils detection checks property keys instead of values; force Android flags.
                configureSshdForAndroid(applicationContext)

                val requestedSafUri = config.rootDirectory
                    ?.takeIf { it.startsWith("content://") }
                    ?.let { Uri.parse(it) }
                val rootDir = resolveServerRootDir(
                    customRoot = config.rootDirectory?.takeUnless { it.startsWith("content://") },
                )
                rootDir.mkdirs()

                val hostKeys = loadOrCreateServerHostKeys()
                val fingerprint = hostKeys.firstOrNull()?.public?.let { pubKey ->
                    val digest = MessageDigest.getInstance("SHA-256").digest(pubKey.encoded)
                    "SHA256:" + Base64.encodeToString(digest, Base64.NO_WRAP or Base64.NO_PADDING)
                } ?: "SHA256:ephemeral"

                val authorizedKey = parseAuthorizedPublicKey(config.authorizedPublicKey)

                val sftpFactory = SftpSubsystemFactory.Builder().build().apply {
                    addSftpEventListener(createServerSftpListener())
                }

                val server = SshServer.setUpDefaultServer().apply {
                    host = "0.0.0.0"
                    port = config.port
                    keyPairProvider = KeyPairProvider.wrap(hostKeys)
                    passwordAuthenticator = PasswordAuthenticator { user, pass, _ ->
                        user == config.username && pass == config.password
                    }
                    publickeyAuthenticator = PublickeyAuthenticator { user, key, _ ->
                        user == config.username && authorizedKey != null && key == authorizedKey
                    }
                    subsystemFactories = listOf(sftpFactory)
                    fileSystemFactory = VirtualFileSystemFactory(rootDir.toPath())
                }

                server.start()
                sshServer = server
                serverUsername = config.username
                serverAuthToken = config.password
                serverRootPath = rootDir.absolutePath
                serverSafTreeUri = requestedSafUri
                serverFingerprint = fingerprint

                showOrUpdateForegroundNotification(
                    title = "Vela Receive Mode (SFTP Server)",
                    text = "Listening on 0.0.0.0:${server.port} · ${config.username}",
                    progress = 0,
                    max = 0,
                    indeterminate = false,
                )

                LocalSftpServerStatus(
                    running = true,
                    port = server.port,
                    username = serverUsername,
                    authToken = serverAuthToken,
                    rootDirectory = serverRootPath,
                    fingerprint = serverFingerprint,
                    safTreeUri = serverSafTreeUri?.toString(),
                )
            }
        }.await()
    }

    fun getLocalSftpServerStatus(): LocalSftpServerStatus {
        synchronized(serverGuard) {
            val server = sshServer
            return LocalSftpServerStatus(
                running = server?.isStarted == true,
                port = server?.port ?: 0,
                username = serverUsername,
                authToken = serverAuthToken,
                rootDirectory = serverRootPath,
                fingerprint = serverFingerprint,
                safTreeUri = serverSafTreeUri?.toString(),
            )
        }
    }

    fun stopLocalSftpServer() {
        stopServerInternal()
        maybeIdleOrStop()
    }

    private fun stopServerInternal() {
        synchronized(serverGuard) {
            runCatching { sshServer?.stop(true) }
            sshServer = null
            serverAuthToken = ""
            serverSafTreeUri = null
            serverHandleBytes.clear()
        }
    }

    private fun createServerSftpListener(): SftpEventListener = object : SftpEventListener {
        private var lastNotifyNs = 0L
        private val startTimesNs = ConcurrentHashMap<String, Long>()
        private val writeHandles = ConcurrentHashMap.newKeySet<String>()

        override fun writing(
            session: ServerSession,
            remoteHandle: String,
            localHandle: FileHandle,
            offset: Long,
            data: ByteArray,
            dataOffset: Int,
            dataLen: Int,
        ) {
            startTimesNs.putIfAbsent(remoteHandle, System.nanoTime())
            writeHandles.add(remoteHandle)
        }

        override fun written(
            session: ServerSession,
            remoteHandle: String,
            localHandle: FileHandle,
            offset: Long,
            data: ByteArray,
            dataOffset: Int,
            dataLen: Int,
            thrown: Throwable?,
        ) {
            if (thrown != null) return
            val counter = serverHandleBytes.computeIfAbsent(remoteHandle) { AtomicLong(0L) }
            val totalWritten = counter.addAndGet(dataLen.toLong())
            val nowNs = System.nanoTime()
            if (nowNs - lastNotifyNs >= PROGRESS_THROTTLE_NS) {
                lastNotifyNs = nowNs
                val startedNs = startTimesNs[remoteHandle] ?: nowNs
                val elapsedMs = ((nowNs - startedNs) / 1_000_000L).coerceAtLeast(1L)
                val speedMbps = computeSpeedMbps(totalWritten, elapsedMs)
                val fileName = localHandle.file.fileName?.toString() ?: "incoming.bin"
                emitProgress(
                    TransferProgressEvent(
                        transferId = "server-$remoteHandle",
                        fileName = fileName,
                        bytesTransferred = totalWritten,
                        totalBytes = totalWritten,
                        speedMbps = speedMbps,
                        direction = "server-receive",
                        completed = false,
                        status = "transferring",
                    ),
                )
            }
        }

        override fun read(
            session: ServerSession,
            remoteHandle: String,
            localHandle: FileHandle,
            offset: Long,
            data: ByteArray,
            dataOffset: Int,
            dataLen: Int,
            readLen: Int,
            thrown: Throwable?,
        ) {
            if (thrown != null || readLen <= 0) return
            startTimesNs.putIfAbsent(remoteHandle, System.nanoTime())
            val counter = serverHandleBytes.computeIfAbsent(remoteHandle) { AtomicLong(0L) }
            val totalRead = counter.addAndGet(readLen.toLong())
            val totalFileSize = runCatching { localHandle.file.toFile().length() }.getOrDefault(totalRead)
            val nowNs = System.nanoTime()
            if (nowNs - lastNotifyNs >= PROGRESS_THROTTLE_NS) {
                lastNotifyNs = nowNs
                val startedNs = startTimesNs[remoteHandle] ?: nowNs
                val elapsedMs = ((nowNs - startedNs) / 1_000_000L).coerceAtLeast(1L)
                val speedMbps = computeSpeedMbps(totalRead, elapsedMs)
                val fileName = localHandle.file.fileName?.toString() ?: "outgoing.bin"
                emitProgress(
                    TransferProgressEvent(
                        transferId = "server-$remoteHandle",
                        fileName = fileName,
                        bytesTransferred = totalRead,
                        totalBytes = totalFileSize.coerceAtLeast(totalRead),
                        speedMbps = speedMbps,
                        direction = "server-send",
                        completed = false,
                        status = "transferring",
                    ),
                )
            }
        }

        override fun closed(
            session: ServerSession,
            remoteHandle: String,
            localHandle: Handle,
            thrown: Throwable?,
        ) {
            val counter = serverHandleBytes.remove(remoteHandle)
            val startedNs = startTimesNs.remove(remoteHandle)
            val wasWrite = writeHandles.remove(remoteHandle)
            if (thrown == null && counter != null && localHandle is FileHandle) {
                val bytes = counter.get()
                val elapsedMs = ((System.nanoTime() - (startedNs ?: System.nanoTime())) / 1_000_000L)
                    .coerceAtLeast(1L)
                val localFile = localHandle.file.toFile()
                val fileName = localFile.name.ifBlank { "transfer.bin" }
                if (wasWrite) {
                    mirrorReceivedFileToSafTreeIfConfigured(localFile, fileName)
                }
                val totalFileSize = runCatching { localFile.length() }
                    .getOrDefault(bytes)
                    .coerceAtLeast(bytes)
                emitProgress(
                    TransferProgressEvent(
                        transferId = "server-$remoteHandle",
                        fileName = fileName,
                        bytesTransferred = bytes,
                        totalBytes = totalFileSize,
                        speedMbps = computeSpeedMbps(bytes, elapsedMs),
                        direction = if (wasWrite) "server-receive" else "server-send",
                        completed = true,
                        status = "completed",
                    ),
                )
            }
        }
    }

    private fun createProgressMonitor(
        transferId: String,
        fileName: String,
        direction: String,
        totalHint: Long,
        startedAtNs: Long,
        onSnapshot: (Long, Long) -> Unit,
    ): SftpProgressMonitor = object : SftpProgressMonitor {
        private var totalBytes = totalHint
        private var transferredBytes = 0L
        private var lastEmitNs = 0L

        override fun init(op: Int, src: String?, dest: String?, max: Long) {
            if (max > 0L) {
                totalBytes = max
            }
            onSnapshot(0L, totalBytes)
            emitProgress(
                TransferProgressEvent(
                    transferId = transferId,
                    fileName = fileName,
                    bytesTransferred = 0L,
                    totalBytes = totalBytes,
                    speedMbps = 0.0,
                    direction = direction,
                    completed = false,
                ),
            )
        }

        override fun count(count: Long): Boolean {
            if (activeTransferJobs[transferId]?.isCancelled == true) {
                return false
            }
            transferredBytes += count
            if (totalBytes < transferredBytes) {
                totalBytes = transferredBytes
            }
            onSnapshot(transferredBytes, totalBytes)

            val nowNs = System.nanoTime()
            if (nowNs - lastEmitNs >= PROGRESS_THROTTLE_NS) {
                lastEmitNs = nowNs
                val elapsedMs = ((nowNs - startedAtNs) / 1_000_000L).coerceAtLeast(1L)
                val speedMbps = computeSpeedMbps(transferredBytes, elapsedMs)
                val percent = if (totalBytes > 0L) {
                    ((transferredBytes * 100L) / totalBytes).toInt().coerceIn(0, 100)
                } else {
                    0
                }
                showOrUpdateForegroundNotification(
                    title = if (direction == "download") "Downloading $fileName" else "Uploading $fileName",
                    text = String.format(Locale.US, "%.1f Mbps · %d%%", speedMbps, percent),
                    progress = percent,
                    max = 100,
                    indeterminate = totalBytes <= 0L,
                )
                emitProgress(
                    TransferProgressEvent(
                        transferId = transferId,
                        fileName = fileName,
                        bytesTransferred = transferredBytes,
                        totalBytes = totalBytes,
                        speedMbps = speedMbps,
                        direction = direction,
                        completed = false,
                    ),
                )
            }
            return true
        }

        override fun end() {
            val elapsedMs = ((System.nanoTime() - startedAtNs) / 1_000_000L).coerceAtLeast(1L)
            val speedMbps = computeSpeedMbps(transferredBytes, elapsedMs)
            onSnapshot(transferredBytes, totalBytes.coerceAtLeast(transferredBytes))
            showOrUpdateForegroundNotification(
                title = "Completed $fileName",
                text = String.format(Locale.US, "%.1f Mbps avg", speedMbps),
                progress = 100,
                max = 100,
                indeterminate = false,
            )
        }
    }

    private data class UploadSource(
        val stream: InputStream,
        val totalBytes: Long,
        val resolvedPath: String,
    )

    private data class DownloadTarget(
        val stream: OutputStream,
        val resolvedPath: String,
        val backingFile: File?,
    )

    private fun openUploadSource(
        localPath: String?,
        dataBase64: String?,
        totalHint: Long,
    ): UploadSource {
        if (!localPath.isNullOrBlank()) {
            if (localPath.startsWith("content://")) {
                val uri = Uri.parse(localPath)
                val sizeFromUri = queryContentUriSize(uri).takeIf { it > 0L } ?: totalHint
                val rawStream = contentResolver.openInputStream(uri)
                    ?: throw IllegalArgumentException("Unable to open content URI: $localPath")
                return UploadSource(
                    stream = BufferedInputStream(rawStream, 64 * 1024),
                    totalBytes = sizeFromUri,
                    resolvedPath = localPath,
                )
            }
            val normalizedPath = if (localPath.startsWith("file://")) {
                Uri.parse(localPath).path ?: localPath.removePrefix("file://")
            } else {
                localPath
            }
            val file = File(normalizedPath)
            if (!file.exists() || !file.canRead()) {
                throw IllegalArgumentException("Local file does not exist or is unreadable: $normalizedPath")
            }
            return UploadSource(
                stream = BufferedInputStream(FileInputStream(file), 64 * 1024),
                totalBytes = file.length(),
                resolvedPath = file.absolutePath,
            )
        }
        if (dataBase64 != null) {
            val raw = Base64.decode(dataBase64, Base64.DEFAULT)
            return UploadSource(
                stream = ByteArrayInputStream(raw),
                totalBytes = raw.size.toLong(),
                resolvedPath = "memory-buffer",
            )
        }
        throw IllegalArgumentException("Either localPath or dataBase64 must be provided for SFTP upload.")
    }

    private fun openDownloadTarget(localPath: String?, fileName: String): DownloadTarget {
        if (!localPath.isNullOrBlank() && localPath.startsWith("content://")) {
            val uri = Uri.parse(localPath)
            val destinationUri = if (DocumentsContract.isTreeUri(uri)) {
                val parentDocId = DocumentsContract.getTreeDocumentId(uri)
                val parentDocUri = DocumentsContract.buildDocumentUriUsingTree(uri, parentDocId)
                DocumentsContract.createDocument(
                    contentResolver,
                    parentDocUri,
                    "application/octet-stream",
                    fileName,
                ) ?: throw IllegalStateException("Unable to create destination document in picked folder.")
            } else {
                uri
            }
            val rawStream = contentResolver.openOutputStream(destinationUri, "w")
                ?: throw IllegalStateException("Unable to open output stream for $destinationUri")
            return DownloadTarget(
                stream = BufferedOutputStream(rawStream, 64 * 1024),
                resolvedPath = destinationUri.toString(),
                backingFile = null,
            )
        }
        val targetFile = resolveDownloadTargetFile(localPath, fileName)
        targetFile.parentFile?.mkdirs()
        return DownloadTarget(
            stream = BufferedOutputStream(FileOutputStream(targetFile), 64 * 1024),
            resolvedPath = targetFile.absolutePath,
            backingFile = targetFile,
        )
    }

    private fun queryContentUriSize(uri: Uri): Long {
        return runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (idx >= 0 && !cursor.isNull(idx)) cursor.getLong(idx) else -1L
                } else {
                    -1L
                }
            } ?: -1L
        }.getOrDefault(-1L)
    }

    private fun resolveFileNameFromPathOrUri(localPath: String?): String? {
        if (localPath.isNullOrBlank()) return null
        if (localPath.startsWith("content://")) {
            val uri = Uri.parse(localPath)
            return runCatching {
                contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                    ?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (idx >= 0) cursor.getString(idx) else null
                        } else {
                            null
                        }
                    }
            }.getOrNull() ?: uri.lastPathSegment
        }
        return File(localPath).name.takeIf { it.isNotBlank() }
    }

    private fun resolveDownloadTargetFile(localPath: String?, fileName: String): File {
        if (!localPath.isNullOrBlank()) {
            val clean = if (localPath.startsWith("file://")) {
                Uri.parse(localPath).path ?: localPath.removePrefix("file://")
            } else {
                localPath
            }
            val candidate = File(clean)
            return if (candidate.isDirectory) File(candidate, fileName) else candidate
        }
        val dir = resolveServerRootDir(null)
        dir.mkdirs()
        return File(dir, fileName)
    }

    private fun resolveServerRootDir(customRoot: String?): File {
        if (!customRoot.isNullOrBlank()) {
            return File(customRoot)
        }
        val externalDownloads = applicationContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        return File(externalDownloads ?: applicationContext.filesDir, "VelaSFTP")
    }

    private fun loadOrCreateServerHostKeys(): List<KeyPair> {
        if (SecurityUtils.isEDDSACurveSupported()) {
            val edPair = runCatching {
                val edFile = File(applicationContext.filesDir, "vela_sftp_ed25519.ser")
                val edProvider = SimpleGeneratorHostKeyProvider(edFile.toPath()).apply {
                    algorithm = "ssh-ed25519"
                }
                edProvider.loadKeys(null).toList()
            }.getOrNull()
            if (!edPair.isNullOrEmpty()) return edPair
        }

        val hostKeyFile = File(applicationContext.filesDir, HOST_KEY_FILENAME)
        val provider = SimpleGeneratorHostKeyProvider(hostKeyFile.toPath()).apply {
            algorithm = KeyUtils.RSA_ALGORITHM
            keySize = 2048
        }
        return provider.loadKeys(null).toList()
    }

    private fun parseAuthorizedPublicKey(rawKey: String?): PublicKey? {
        if (rawKey.isNullOrBlank()) return null
        return runCatching {
            val entry = PublicKeyEntry.parsePublicKeyEntry(rawKey.trim())
            entry.resolvePublicKey(null, null, null)
        }.getOrNull()
    }

    private fun looksLikePrivateKey(credential: String): Boolean {
        return credential.contains("PRIVATE KEY") || credential.contains("OPENSSH PRIVATE KEY")
    }

    private fun ensureRemoteDirWithSftpClient(sftp: SftpClient, remoteDir: String): Boolean {
        val normalized = remoteDir.replace('\\', '/').trimEnd('/')
        if (normalized.isEmpty() || normalized == ".") return true
        val segments = normalized.split('/').filter { it.isNotBlank() }
        var current = if (normalized.startsWith('/')) "" else "."
        for (seg in segments) {
            current = if (current == ".") seg else "$current/$seg"
            val exists = runCatching { sftp.stat(current) }.isSuccess
            if (!exists) {
                val created = runCatching { sftp.mkdir(current) }.isSuccess
                if (!created && runCatching { sftp.stat(current) }.isFailure) {
                    return false
                }
            }
        }
        return true
    }

    private fun mirrorReceivedFileToSafTreeIfConfigured(localFile: File, fileName: String) {
        val treeUri = serverSafTreeUri ?: return
        if (!localFile.exists() || !localFile.isFile) return
        runCatching {
            val parentDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val parentDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
            val createdUri = DocumentsContract.createDocument(
                contentResolver,
                parentDocUri,
                "application/octet-stream",
                fileName,
            ) ?: return
            contentResolver.openOutputStream(createdUri, "w")?.use { out ->
                BufferedInputStream(FileInputStream(localFile), 64 * 1024).use { input ->
                    input.copyTo(out, 64 * 1024)
                }
                out.flush()
            }
        }
    }

    private fun ensureRemoteParentDirectories(channel: ChannelSftp, remotePath: String) {
        val normalized = remotePath.replace('\\', '/')
        val lastSlash = normalized.lastIndexOf('/')
        if (lastSlash <= 0) return
        val parent = normalized.substring(0, lastSlash)
        val segments = parent.split('/').filter { it.isNotBlank() }
        var current = if (parent.startsWith('/')) "" else "."
        for (segment in segments) {
            current = if (current == ".") segment else "$current/$segment"
            val exists = runCatching { channel.stat(current) }.isSuccess
            if (!exists) {
                runCatching { channel.mkdir(current) }
            }
        }
    }

    private fun createNotificationChannel() {
        val channel = NotificationChannel(
            CHANNEL_ID,
            CHANNEL_NAME,
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = CHANNEL_DESCRIPTION
            setShowBadge(false)
        }
        val manager = getSystemService(NotificationManager::class.java)
        manager?.createNotificationChannel(channel)
    }

    private fun buildNotification(
        title: String,
        text: String,
        progress: Int,
        max: Int,
        indeterminate: Boolean,
    ): Notification {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPendingIntent = PendingIntent.getActivity(
            this,
            REQUEST_CODE_OPEN_APP,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopIntent = Intent(this, TransferForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(
            this,
            REQUEST_CODE_STOP,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setProgress(max, progress, indeterminate)
            .setContentIntent(contentPendingIntent)
            .addAction(0, ACTION_STOP_LABEL, stopPendingIntent)
            .build()
    }

    @Suppress("DEPRECATION")
    private fun acquireLocks() {
        synchronized(lockGuard) {
            val powerManager = applicationContext.getSystemService(POWER_SERVICE) as? PowerManager
            if (powerManager != null) {
                val cpuLock = wakeLock ?: powerManager.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    WAKE_LOCK_TAG,
                ).apply {
                    setReferenceCounted(false)
                    wakeLock = this
                }
                cpuLock.acquire(WAKE_LOCK_TIMEOUT_MS)
            }

            val wifiManager = applicationContext.getSystemService(WIFI_SERVICE) as? WifiManager
            if (wifiManager != null) {
                val netLock = wifiLock ?: wifiManager.createWifiLock(
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF,
                    WIFI_LOCK_TAG,
                ).apply {
                    setReferenceCounted(false)
                    wifiLock = this
                }
                if (!netLock.isHeld) {
                    netLock.acquire()
                }
            }
        }
    }

    private fun releaseLocks() {
        synchronized(lockGuard) {
            try {
                if (wakeLock?.isHeld == true) {
                    wakeLock?.release()
                }
            } catch (_: RuntimeException) {
                // Ignore if already released by timeout
            } finally {
                wakeLock = null
            }

            try {
                if (wifiLock?.isHeld == true) {
                    wifiLock?.release()
                }
            } catch (_: RuntimeException) {
                // Ignore if already released
            } finally {
                wifiLock = null
            }
        }
    }

    companion object {
        const val CHANNEL_ID = "vela_sftp_transfers"
        private const val CHANNEL_NAME = "File Transfers"
        private const val CHANNEL_DESCRIPTION = "Shows active Vela SFTP and P2P transfer progress"
        const val NOTIFICATION_ID = 4201

        const val ACTION_START = "com.aadicore.velasftp.action.START_TRANSFER"
        const val ACTION_UPDATE_PROGRESS = "com.aadicore.velasftp.action.UPDATE_TRANSFER_PROGRESS"
        const val ACTION_STOP = "com.aadicore.velasftp.action.STOP_TRANSFER"

        const val EXTRA_TITLE = "extra_title"
        const val EXTRA_TEXT = "extra_text"
        const val EXTRA_PROGRESS = "extra_progress"
        const val EXTRA_MAX = "extra_max"
        const val EXTRA_INDETERMINATE = "extra_indeterminate"

        private const val DEFAULT_STATUS_TEXT = "Transfer in progress"
        private const val ACTION_STOP_LABEL = "Stop"
        private const val DEFAULT_MAX_PROGRESS = 100
        private const val DEFAULT_SFTP_PORT = 2222
        private const val DEFAULT_SERVER_USER = "vela"
        private const val HOST_KEY_FILENAME = "vela_sftp_hostkey.ser"
        private const val WAKE_LOCK_TAG = "VelaSftp::TransferWakeLock"
        private const val WIFI_LOCK_TAG = "VelaSftp::TransferWifiLock"
        private const val WAKE_LOCK_TIMEOUT_MS = 60 * 60 * 1000L // 1 hour safety cap
        private const val PROGRESS_THROTTLE_NS = 80_000_000L // ~12.5 Hz updates to WebView
        private const val REQUEST_CODE_OPEN_APP = 1001
        private const val REQUEST_CODE_STOP = 1002

        @Volatile
        private var activeInstance: TransferForegroundService? = null

        @Volatile
        private var pendingReadyDeferred: CompletableDeferred<TransferForegroundService>? = null

        private val progressListeners = CopyOnWriteArraySet<ProgressListener>()

        fun addProgressListener(listener: ProgressListener) {
            progressListeners.add(listener)
        }

        fun removeProgressListener(listener: ProgressListener) {
            progressListeners.remove(listener)
        }

        private fun emitProgress(event: TransferProgressEvent) {
            for (listener in progressListeners) {
                listener.onTransferProgress(event)
            }
        }

        private fun computeSpeedMbps(bytes: Long, elapsedMs: Long): Double {
            if (bytes <= 0L || elapsedMs <= 0L) return 0.0
            val mbps = (bytes * 8.0) / (elapsedMs / 1000.0) / 1_000_000.0
            return (mbps * 100.0).roundToInt() / 100.0
        }

        suspend fun ensureStarted(
            context: Context,
            title: String = "Vela SFTP",
            text: String = DEFAULT_STATUS_TEXT,
        ): TransferForegroundService {
            activeInstance?.let { return it }
            val deferred = pendingReadyDeferred ?: CompletableDeferred<TransferForegroundService>().also {
                pendingReadyDeferred = it
            }
            val intent = Intent(context.applicationContext, TransferForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_TEXT, text)
                putExtra(EXTRA_INDETERMINATE, true)
            }
            ContextCompat.startForegroundService(context.applicationContext, intent)
            return deferred.await()
        }

        fun getActiveInstance(): TransferForegroundService? = activeInstance

        fun configureSshdForAndroid(context: Context) {
            System.setProperty("org.apache.sshd.androidMode", "true")
            System.setProperty("org.apache.sshd.dalvikMachine", "true")
            System.setProperty("user.home", context.applicationContext.filesDir.absolutePath)
            OsUtils.setAndroid(true)
            OsUtils.setDalvikMachine(true)
        }

        suspend fun probeSftpEndpoint(
            context: Context,
            host: String,
            port: Int,
            username: String?,
            passwordOrKey: String?,
            timeoutMs: Int = 6_000,
        ): SftpEndpointProbeResult = withContext(Dispatchers.IO) {
            val startedNs = System.nanoTime()
            val tcpReachable = runCatching {
                Socket().use { sock ->
                    sock.connect(InetSocketAddress(host, port), timeoutMs)
                    true
                }
            }.getOrDefault(false)

            if (!tcpReachable) {
                val rttMs = ((System.nanoTime() - startedNs) / 1_000_000L).coerceAtLeast(1L)
                return@withContext SftpEndpointProbeResult(
                    host = host,
                    port = port,
                    reachable = false,
                    authenticated = false,
                    sftpSubsystemOk = false,
                    rttMs = rttMs,
                    fingerprint = "",
                    error = "TCP connection to $host:$port failed or timed out.",
                )
            }

            if (username.isNullOrBlank()) {
                val rttMs = ((System.nanoTime() - startedNs) / 1_000_000L).coerceAtLeast(1L)
                return@withContext SftpEndpointProbeResult(
                    host = host,
                    port = port,
                    reachable = true,
                    authenticated = false,
                    sftpSubsystemOk = false,
                    rttMs = rttMs,
                    fingerprint = "",
                )
            }

            configureSshdForAndroid(context)
            var fingerprint = ""
            val client = SshClient.setUpDefaultClient().apply {
                serverKeyVerifier = org.apache.sshd.client.keyverifier.ServerKeyVerifier { _, _, serverKey ->
                    fingerprint = runCatching {
                        val digest = MessageDigest.getInstance("SHA-256").digest(serverKey.encoded)
                        "SHA256:" + Base64.encodeToString(digest, Base64.NO_WRAP or Base64.NO_PADDING)
                    }.getOrDefault("")
                    true
                }
            }
            client.start()

            try {
                val session = client.connect(username, host, port)
                    .verify(timeoutMs.toLong())
                    .session
                try {
                    val credential = passwordOrKey?.trim().orEmpty()
                    if (credential.isNotEmpty()) {
                        if (credential.contains("PRIVATE KEY") || credential.contains("OPENSSH PRIVATE KEY")) {
                            val loadedPairs = SecurityUtils.loadKeyPairIdentities(
                                null,
                                NamedResource.ofName("vela-probe-key"),
                                ByteArrayInputStream(credential.toByteArray(Charsets.UTF_8)),
                                null,
                            )
                            var addedKey = false
                            for (kp in loadedPairs) {
                                session.addPublicKeyIdentity(kp)
                                addedKey = true
                            }
                            if (!addedKey) {
                                session.addPasswordIdentity(credential)
                            }
                        } else {
                            session.addPasswordIdentity(credential)
                        }
                    }

                    session.auth().verify(timeoutMs.toLong())

                    val sftpOk = runCatching {
                        SftpClientFactory.instance().createSftpClient(session).use { sftp ->
                            sftp.stat(".")
                        }
                        true
                    }.getOrDefault(false)

                    val rttMs = ((System.nanoTime() - startedNs) / 1_000_000L).coerceAtLeast(1L)
                    SftpEndpointProbeResult(
                        host = host,
                        port = port,
                        reachable = true,
                        authenticated = true,
                        sftpSubsystemOk = sftpOk,
                        rttMs = rttMs,
                        fingerprint = fingerprint,
                    )
                } finally {
                    runCatching { session.close(false) }
                }
            } catch (err: Exception) {
                val rttMs = ((System.nanoTime() - startedNs) / 1_000_000L).coerceAtLeast(1L)
                SftpEndpointProbeResult(
                    host = host,
                    port = port,
                    reachable = true,
                    authenticated = false,
                    sftpSubsystemOk = false,
                    rttMs = rttMs,
                    fingerprint = fingerprint,
                    error = err.message ?: "SFTP authentication or subsystem probe failed.",
                )
            } finally {
                runCatching { client.stop() }
            }
        }

        @JvmStatic
        @Suppress("unused")
        fun startTransfer(
            context: Context,
            title: String,
            text: String,
            progress: Int = 0,
            max: Int = DEFAULT_MAX_PROGRESS,
            indeterminate: Boolean = true,
        ) {
            val intent = Intent(context, TransferForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_TEXT, text)
                putExtra(EXTRA_PROGRESS, progress)
                putExtra(EXTRA_MAX, max)
                putExtra(EXTRA_INDETERMINATE, indeterminate)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        @JvmStatic
        @Suppress("unused")
        fun updateProgress(
            context: Context,
            title: String,
            text: String,
            progress: Int,
            max: Int = DEFAULT_MAX_PROGRESS,
            indeterminate: Boolean = false,
        ) {
            val intent = Intent(context, TransferForegroundService::class.java).apply {
                action = ACTION_UPDATE_PROGRESS
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_TEXT, text)
                putExtra(EXTRA_PROGRESS, progress)
                putExtra(EXTRA_MAX, max)
                putExtra(EXTRA_INDETERMINATE, indeterminate)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        @JvmStatic
        @Suppress("unused")
        fun stopTransfer(context: Context) {
            context.stopService(Intent(context, TransferForegroundService::class.java))
        }
    }
}
