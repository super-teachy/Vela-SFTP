package com.aadicore.velasftp

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult as BleScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.ScanResult
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.ParcelUuid
import android.os.PowerManager
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.getcapacitor.util.PermissionHelper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.spec.ECGenParameterSpec
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

@CapacitorPlugin(
    name = "VelaNative",
    permissions = [
        Permission(
            alias = VelaNativePlugin.PERM_BLUETOOTH_SCAN,
            strings = [Manifest.permission.BLUETOOTH_SCAN],
        ),
        Permission(
            alias = VelaNativePlugin.PERM_BLUETOOTH_CONNECT,
            strings = [Manifest.permission.BLUETOOTH_CONNECT],
        ),
        Permission(
            alias = VelaNativePlugin.PERM_BLUETOOTH_ADVERTISE,
            strings = [Manifest.permission.BLUETOOTH_ADVERTISE],
        ),
        Permission(
            alias = VelaNativePlugin.PERM_NEARBY_WIFI_DEVICES,
            strings = [Manifest.permission.NEARBY_WIFI_DEVICES],
        ),
        Permission(
            alias = VelaNativePlugin.PERM_NOTIFICATIONS,
            strings = [Manifest.permission.POST_NOTIFICATIONS],
        ),
        Permission(
            alias = VelaNativePlugin.PERM_LOCATION,
            strings = [Manifest.permission.ACCESS_FINE_LOCATION],
        ),
    ],
)
class VelaNativePlugin : Plugin() {

    private val pluginScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val progressListener = TransferForegroundService.ProgressListener { event ->
        val payload = JSObject().apply {
            put("transferId", event.transferId)
            put("fileName", event.fileName)
            put("bytesTransferred", event.bytesTransferred)
            put("totalBytes", event.totalBytes)
            put("speedMbps", event.speedMbps)
            put("direction", event.direction)
            put("completed", event.completed)
            put("status", event.status)
        }
        notifyListeners(EVENT_TRANSFER_PROGRESS, payload)
    }

    // Active BLE GATT / advertising / scanning state
    private val discoveredBlePeers = ConcurrentHashMap<String, BlePeerRecord>()
    private val gattWriteBuffers = ConcurrentHashMap<String, ByteArrayOutputStream>()
    private var activeScanJob: Job? = null
    private var activeScanCallback: ScanCallback? = null
    private var activeScanner: BluetoothLeScanner? = null
    private var activeAdvertiser: BluetoothLeAdvertiser? = null
    private var activeAdvertiseCallback: AdvertiseCallback? = null
    private var activeGattServer: BluetoothGattServer? = null
    private var activeClientGatt: BluetoothGatt? = null

    // LAN mDNS (NsdManager) discovery & advertising state
    private val discoveredNsdPeers = ConcurrentHashMap<String, NsdPeerRecord>()
    private val nsdResolveChannel = Channel<NsdServiceInfo>(Channel.UNLIMITED)
    private var nsdResolveWorkerJob: Job? = null
    private var nsdManager: NsdManager? = null
    private var nsdDiscoveryListener: NsdManager.DiscoveryListener? = null
    private var nsdRegistrationListener: NsdManager.RegistrationListener? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private val activeShareIds = ConcurrentHashMap.newKeySet<String>()

    @Volatile
    private var registeredNsdServiceName: String? = null

    // Explicit SAF ActivityResultLaunchers
    private var pickFilesLauncher: ActivityResultLauncher<Intent>? = null
    private var pickReceiveFolderLauncher: ActivityResultLauncher<Intent>? = null

    @Volatile
    private var pendingPickFilesCallId: String? = null

    @Volatile
    private var pendingPickFolderCallId: String? = null

    @Volatile
    private var localHandshakePayloadBytes: ByteArray = ByteArray(0)

    @Volatile
    private var cachedEphemeralPubKeyBase64: String? = null

    private data class BlePeerRecord(
        val address: String,
        val name: String,
        val rssi: Int,
        val serviceUuids: List<String>,
        val lastSeenAt: Long,
    ) {
        fun toJSObject(): JSObject = JSObject().apply {
            put("id", "ble-$address")
            put("address", address)
            put("name", name)
            put("rssi", rssi)
            put("serviceUuids", JSArray(serviceUuids))
            put("lastSeenAt", lastSeenAt)
        }
    }

    private data class NsdPeerRecord(
        val serviceName: String,
        val deviceName: String,
        val platform: String,
        val hostIp: String,
        val sftpPort: Int,
        val wifi5Capable: Boolean,
        val lastSeenAt: Long,
        val shareId: String? = null,
    ) {
        fun toJSObject(): JSObject = JSObject().apply {
            put("id", "mdns-$hostIp-$sftpPort")
            put("serviceName", serviceName)
            put("deviceName", deviceName)
            put("platform", platform)
            put("hostIp", hostIp)
            put("sftpPort", sftpPort)
            put("wifi5Capable", wifi5Capable)
            put("shareId", shareId ?: "")
            put("lastSeenAt", lastSeenAt)
        }
    }

    override fun load() {
        super.load()
        TransferForegroundService.addProgressListener(progressListener)
        nsdManager = context.applicationContext.getSystemService(Context.NSD_SERVICE) as? NsdManager

        pickFilesLauncher = bridge.registerForActivityResult(
            ActivityResultContracts.StartActivityForResult(),
        ) { result ->
            val callId = pendingPickFilesCallId
            pendingPickFilesCallId = null
            val savedCall = callId?.let { bridge.getSavedCall(it) } ?: return@registerForActivityResult
            bridge.releaseCall(savedCall)
            processDocumentPickerResult(savedCall, "files", result)
        }

        pickReceiveFolderLauncher = bridge.registerForActivityResult(
            ActivityResultContracts.StartActivityForResult(),
        ) { result ->
            val callId = pendingPickFolderCallId
            pendingPickFolderCallId = null
            val savedCall = callId?.let { bridge.getSavedCall(it) } ?: return@registerForActivityResult
            bridge.releaseCall(savedCall)
            processDocumentPickerResult(savedCall, "folder", result)
        }

        startNsdResolveWorker()
    }

    override fun handleOnDestroy() {
        TransferForegroundService.removeProgressListener(progressListener)
        stopNsdDiscoveryInternal()
        unregisterNsdServiceInternal()
        activeShareIds.clear()
        runCatching { TransferForegroundService.getActiveInstance()?.setActiveShareSessions(0) }
        nsdResolveWorkerJob?.cancel()
        nsdResolveChannel.close()
        stopBleScanInternal()
        stopBleHandshakeInternal()
        pluginScope.cancel()
        super.handleOnDestroy()
    }

    // -------------------------------------------------------------------------
    // Runtime Permission Helpers (BLUETOOTH_*, NEARBY_WIFI_DEVICES, POST_NOTIFICATIONS)
    // -------------------------------------------------------------------------

    @PluginMethod
    fun checkVelaPermissions(call: PluginCall) {
        call.resolve(buildPermissionStatusObject())
    }

    @PluginMethod
    fun requestVelaPermissions(call: PluginCall) {
        val scope = call.getString("scope", "all")?.lowercase() ?: "all"
        val aliases = aliasesForScope(scope)
        val missingStrings = permissionStringsForAliases(aliases)

        if (missingStrings.isEmpty() || PermissionHelper.hasPermissions(context, missingStrings)) {
            call.resolve(buildPermissionStatusObject())
            return
        }
        requestPermissionForAliases(aliases, call, "handleVelaPermissionsCallback")
    }

    @PermissionCallback
    private fun handleVelaPermissionsCallback(call: PluginCall) {
        call.resolve(buildPermissionStatusObject())
    }

    private fun aliasesForScope(scope: String): Array<String> {
        val list = mutableListOf<String>()
        if (scope == "ble" || scope == "all") {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                list += PERM_BLUETOOTH_SCAN
                list += PERM_BLUETOOTH_CONNECT
                list += PERM_BLUETOOTH_ADVERTISE
            } else {
                list += PERM_LOCATION
            }
        }
        if ((scope == "wifi" || scope == "discovery" || scope == "all") &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
        ) {
            list += PERM_NEARBY_WIFI_DEVICES
        }
        if ((scope == "notifications" || scope == "all") &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
        ) {
            list += PERM_NOTIFICATIONS
        }
        return list.toTypedArray()
    }

    private fun requiredBleScanAliases(): Array<String> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(PERM_BLUETOOTH_SCAN, PERM_BLUETOOTH_CONNECT)
        } else {
            arrayOf(PERM_LOCATION)
        }

    private fun requiredBleHandshakeAliases(): Array<String> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(PERM_BLUETOOTH_ADVERTISE, PERM_BLUETOOTH_CONNECT, PERM_BLUETOOTH_SCAN)
        } else {
            arrayOf(PERM_LOCATION)
        }

    private fun requiredWifiDiscoveryAliases(): Array<String> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            arrayOf(PERM_NEARBY_WIFI_DEVICES)
        } else {
            emptyArray()
        }

    private fun permissionStringsForAliases(aliases: Array<String>): Array<String> {
        val perms = LinkedHashSet<String>()
        for (alias in aliases) {
            when (alias) {
                PERM_BLUETOOTH_SCAN -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    perms += Manifest.permission.BLUETOOTH_SCAN
                }
                PERM_BLUETOOTH_CONNECT -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    perms += Manifest.permission.BLUETOOTH_CONNECT
                }
                PERM_BLUETOOTH_ADVERTISE -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    perms += Manifest.permission.BLUETOOTH_ADVERTISE
                }
                PERM_NEARBY_WIFI_DEVICES -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    perms += Manifest.permission.NEARBY_WIFI_DEVICES
                }
                PERM_NOTIFICATIONS -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    perms += Manifest.permission.POST_NOTIFICATIONS
                }
                PERM_LOCATION -> if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                    perms += Manifest.permission.ACCESS_FINE_LOCATION
                }
            }
        }
        return perms.toTypedArray()
    }

    private fun buildPermissionStatusObject(): JSObject {
        val bleScanGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PermissionHelper.hasPermissions(context, arrayOf(Manifest.permission.BLUETOOTH_SCAN))
        } else {
            PermissionHelper.hasPermissions(context, arrayOf(Manifest.permission.ACCESS_FINE_LOCATION))
        }
        val bleConnectGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PermissionHelper.hasPermissions(context, arrayOf(Manifest.permission.BLUETOOTH_CONNECT))
        } else {
            true
        }
        val bleAdvertiseGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PermissionHelper.hasPermissions(context, arrayOf(Manifest.permission.BLUETOOTH_ADVERTISE))
        } else {
            true
        }
        val nearbyWifiGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PermissionHelper.hasPermissions(context, arrayOf(Manifest.permission.NEARBY_WIFI_DEVICES))
        } else {
            true
        }
        val notificationsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PermissionHelper.hasPermissions(context, arrayOf(Manifest.permission.POST_NOTIFICATIONS))
        } else {
            true
        }
        val allGranted = bleScanGranted &&
            bleConnectGranted &&
            bleAdvertiseGranted &&
            nearbyWifiGranted &&
            notificationsGranted
        return JSObject().apply {
            put("bluetoothScan", bleScanGranted)
            put("bluetoothConnect", bleConnectGranted)
            put("bluetoothAdvertise", bleAdvertiseGranted)
            put("nearbyWifiDevices", nearbyWifiGranted)
            put("postNotifications", notificationsGranted)
            put("allGranted", allGranted)
        }
    }

    // -------------------------------------------------------------------------
    // LAN mDNS Peer Discovery via Android NsdManager (_velasftp._tcp.)
    // -------------------------------------------------------------------------

    @PluginMethod
    fun startDiscovery(call: PluginCall) {
        val aliases = requiredWifiDiscoveryAliases()
        val requiredStrings = permissionStringsForAliases(aliases)
        if (requiredStrings.isNotEmpty() && !PermissionHelper.hasPermissions(context, requiredStrings)) {
            if (!PermissionHelper.hasDefinedPermissions(context, requiredStrings)) {
                call.reject(
                    "NEARBY_WIFI_DEVICES permission is missing from AndroidManifest.xml.",
                    "PERMISSION_UNDEFINED",
                )
                return
            }
            requestPermissionForAliases(aliases, call, "handleDiscoveryPermissions")
            return
        }
        executeStartDiscovery(call)
    }

    @PermissionCallback
    private fun handleDiscoveryPermissions(call: PluginCall) {
        val requiredStrings = permissionStringsForAliases(requiredWifiDiscoveryAliases())
        if (requiredStrings.isNotEmpty() && !PermissionHelper.hasPermissions(context, requiredStrings)) {
            call.reject(
                "Nearby Wi-Fi Devices permission is required for LAN mDNS peer discovery.",
                "PERMISSION_DENIED",
                buildPermissionStatusObject(),
            )
            return
        }
        executeStartDiscovery(call)
    }

    @PluginMethod
    fun stopDiscovery(call: PluginCall) {
        val unregister = call.getBoolean("unregister", false) ?: false
        stopNsdDiscoveryInternal()
        if (unregister) {
            unregisterNsdServiceInternal()
        }
        call.resolve(JSObject().apply { put("discovering", false) })
    }

    @PluginMethod
    fun startShareKeepAlive(call: PluginCall) {
        val shareId = call.getString("shareId")?.trim().orEmpty()
        if (shareId.isBlank() || shareId.length > 128) {
            call.reject("A valid active share ID is required.", "INVALID_SHARE_ID")
            return
        }
        val deviceName = call.getString("deviceName")?.takeIf { it.isNotBlank() }
            ?: "${Build.MODEL} (Android)"
        val port = (call.getInt("port", DEFAULT_SFTP_PORT) ?: DEFAULT_SFTP_PORT).coerceIn(1, 65535)
        activeShareIds.add(shareId)

        pluginScope.launch {
            try {
                val service = TransferForegroundService.ensureStarted(
                    context = context,
                    title = "Vela SFTP — Active Transfer",
                    text = "Keeping the active share available",
                )
                service.setActiveShareSessions(activeShareIds.size)
                val serverStatus = service.getLocalSftpServerStatus()
                if (serverStatus.running) {
                    registerNsdServiceInternal(
                        hostIp = resolveLocalIpv4Address(),
                        port = serverStatus.port.takeIf { it > 0 } ?: port,
                        deviceName = deviceName,
                        wifi5Capable = inspectWifiLink().isWifi5OrHigher,
                        shareId = shareId,
                    )
                }
                call.resolve(JSObject().apply { put("active", true) })
            } catch (err: Throwable) {
                activeShareIds.remove(shareId)
                call.reject(
                    err.message ?: "Could not keep the share active.",
                    "SHARE_KEEPALIVE_FAILED",
                    Exception(err.message ?: err.toString(), err),
                )
            }
        }
    }

    @PluginMethod
    fun stopShareKeepAlive(call: PluginCall) {
        val shareId = call.getString("shareId")?.trim().orEmpty()
        activeShareIds.remove(shareId)
        val service = TransferForegroundService.getActiveInstance()
        service?.setActiveShareSessions(activeShareIds.size)
        val serverStatus = service?.getLocalSftpServerStatus()
        if (activeShareIds.isEmpty()) {
            if (serverStatus?.running != true) {
                unregisterNsdServiceInternal()
            } else {
                registerNsdServiceInternal(
                    hostIp = resolveLocalIpv4Address(),
                    port = serverStatus.port,
                    deviceName = "${Build.MODEL} (Android)",
                    wifi5Capable = inspectWifiLink().isWifi5OrHigher,
                )
            }
        }
        call.resolve(JSObject().apply { put("active", activeShareIds.isNotEmpty()) })
    }

    private fun executeStartDiscovery(call: PluginCall) {
        val manager = nsdManager
        if (manager == null) {
            call.reject("Android NsdManager is unavailable on this device.", "NSD_UNAVAILABLE")
            return
        }
        if (!acquireMulticastLock()) {
            call.reject("Could not acquire the Wi-Fi multicast lock for mDNS discovery.", "MULTICAST_LOCK_FAILED")
            return
        }

        // If SFTP server is already active (or caller requested advertising), ensure service is registered.
        val serverStatus = TransferForegroundService.getActiveInstance()?.getLocalSftpServerStatus()
        val shouldAdvertise = call.getBoolean("advertise", serverStatus?.running == true) ?: false
        if (shouldAdvertise) {
            val advertisePort = call.getInt("port")
                ?: serverStatus?.port?.takeIf { it > 0 }
                ?: DEFAULT_SFTP_PORT
            val advertiseName = call.getString("deviceName")?.takeIf { it.isNotBlank() }
                ?: "${Build.MODEL} (Android)"
            val link = inspectWifiLink()
            registerNsdServiceInternal(
                hostIp = resolveLocalIpv4Address(),
                port = advertisePort,
                deviceName = advertiseName,
                wifi5Capable = link.isWifi5OrHigher,
                shareId = activeShareIds.firstOrNull(),
            )
        }

        stopNsdDiscoveryInternal()
        discoveredNsdPeers.clear()

        val startedDeferred = CompletableDeferred<Unit>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                if (!startedDeferred.isCompleted) {
                    startedDeferred.completeExceptionally(
                        IllegalStateException("NSD discovery failed to start (code=$errorCode)."),
                    )
                }
                stopNsdDiscoveryInternal()
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                runCatching { manager.stopServiceDiscovery(this) }
            }

            override fun onDiscoveryStarted(serviceType: String) {
                if (!startedDeferred.isCompleted) {
                    startedDeferred.complete(Unit)
                }
            }

            override fun onDiscoveryStopped(serviceType: String) = Unit

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (serviceInfo.serviceType?.contains("velasftp") != true) return
                val selfName = registeredNsdServiceName
                if (selfName != null && serviceInfo.serviceName == selfName) return
                nsdResolveChannel.trySend(serviceInfo)
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) {
                val lostName = serviceInfo.serviceName ?: return
                val removed = discoveredNsdPeers.remove(lostName)
                val payload = removed?.toJSObject() ?: JSObject().apply {
                    put("serviceName", lostName)
                    put("deviceName", lostName)
                    put("platform", "unknown")
                    put("hostIp", "")
                    put("sftpPort", DEFAULT_SFTP_PORT)
                    put("wifi5Capable", false)
                }
                notifyListeners(EVENT_PEER_LOST, payload)
            }
        }

        nsdDiscoveryListener = listener
        try {
            manager.discoverServices(NSD_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (err: Exception) {
            nsdDiscoveryListener = null
            call.reject(err.message ?: "Unable to start LAN mDNS discovery.", "NSD_FAILED", err)
            return
        }

        pluginScope.launch {
            try {
                withTimeoutOrNull(4_000L) { startedDeferred.await() }
                val peersArray = JSArray()
                discoveredNsdPeers.values.forEach { peersArray.put(it.toJSObject()) }
                call.resolve(
                    JSObject().apply {
                        put("discovering", true)
                        put("serviceType", NSD_SERVICE_TYPE)
                        put("peers", peersArray)
                    },
                )
            } catch (err: Exception) {
                call.reject(err.message ?: "LAN mDNS discovery failed.", "NSD_FAILED", err)
            }
        }
    }

    private fun startNsdResolveWorker() {
        nsdResolveWorkerJob?.cancel()
        nsdResolveWorkerJob = pluginScope.launch(Dispatchers.IO) {
            for (serviceInfo in nsdResolveChannel) {
                val resolved = resolveNsdServiceSequentially(serviceInfo) ?: continue
                val selfName = registeredNsdServiceName
                if (selfName != null && resolved.serviceName == selfName) continue

                val peer = parseNsdPeerRecord(resolved)
                if (peer.hostIp.isBlank() || peer.hostIp == resolveLocalIpv4Address() && peer.serviceName == selfName) {
                    continue
                }
                discoveredNsdPeers[peer.serviceName] = peer
                notifyListeners(EVENT_PEER_DISCOVERED, peer.toJSObject())
                notifyListeners(EVENT_PEER_FOUND, peer.toJSObject())
            }
        }
    }

    @Suppress("DEPRECATION")
    private suspend fun resolveNsdServiceSequentially(serviceInfo: NsdServiceInfo): NsdServiceInfo? {
        val manager = nsdManager ?: return null
        return withTimeoutOrNull(3_500L) {
            val deferred = CompletableDeferred<NsdServiceInfo?>()
            manager.resolveService(
                serviceInfo,
                object : NsdManager.ResolveListener {
                    override fun onResolveFailed(failedInfo: NsdServiceInfo, errorCode: Int) {
                        if (!deferred.isCompleted) deferred.complete(null)
                    }

                    override fun onServiceResolved(resolvedInfo: NsdServiceInfo) {
                        if (!deferred.isCompleted) deferred.complete(resolvedInfo)
                    }
                },
            )
            deferred.await()
        }
    }

    @Suppress("DEPRECATION")
    private fun parseNsdPeerRecord(info: NsdServiceInfo): NsdPeerRecord {
        val attrs = info.attributes
        fun attrString(key: String): String? =
            attrs?.get(key)?.let { bytes -> String(bytes, Charsets.UTF_8).trim().takeIf { it.isNotEmpty() } }

        val hostFromApi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            info.hostAddresses.firstOrNull { it is Inet4Address }?.hostAddress
                ?: info.hostAddresses.firstOrNull()?.hostAddress
        } else {
            info.host?.hostAddress
        }

        val hostIp = attrString("hostIp") ?: hostFromApi.orEmpty()
        val sftpPort = attrString("sftpPort")?.toIntOrNull()
            ?: info.port.takeIf { it > 0 }
            ?: DEFAULT_SFTP_PORT
        val deviceName = attrString("deviceName")
            ?: info.serviceName?.takeIf { it.isNotBlank() }
            ?: "Vela Peer ($hostIp)"
        val platform = attrString("platform") ?: "desktop"
        val wifi5Capable = attrString("wifi5Capable")?.equals("true", ignoreCase = true) ?: true

        return NsdPeerRecord(
            serviceName = info.serviceName ?: deviceName,
            deviceName = deviceName,
            platform = platform,
            hostIp = hostIp,
            sftpPort = sftpPort,
            wifi5Capable = wifi5Capable,
            lastSeenAt = System.currentTimeMillis(),
            shareId = attrString("shareId"),
        )
    }

    private fun registerNsdServiceInternal(
        hostIp: String,
        port: Int,
        deviceName: String,
        wifi5Capable: Boolean,
        shareId: String? = activeShareIds.firstOrNull(),
    ) {
        val manager = nsdManager ?: return
        unregisterNsdServiceInternal()
        if (!acquireMulticastLock()) return

        val sanitizedModel = Build.MODEL.replace(Regex("[^A-Za-z0-9_-]"), "").take(14).ifEmpty { "Android" }
        val serviceInfo = NsdServiceInfo().apply {
            this.serviceName = "VelaSFTP-$sanitizedModel-$port"
            this.serviceType = NSD_SERVICE_TYPE
            this.port = port
            setAttribute("deviceName", deviceName)
            setAttribute("platform", "android")
            setAttribute("hostIp", hostIp)
            setAttribute("sftpPort", port.toString())
            setAttribute("wifi5Capable", if (wifi5Capable) "true" else "false")
            shareId?.take(128)?.let { setAttribute("shareId", it) }
        }

        val regListener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(registeredInfo: NsdServiceInfo) {
                registeredNsdServiceName = registeredInfo.serviceName
            }

            override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                registeredNsdServiceName = null
            }

            override fun onServiceUnregistered(info: NsdServiceInfo) {
                if (registeredNsdServiceName == info.serviceName) {
                    registeredNsdServiceName = null
                }
            }

            override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) = Unit
        }

        nsdRegistrationListener = regListener
        runCatching {
            manager.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, regListener)
        }.onFailure {
            nsdRegistrationListener = null
            registeredNsdServiceName = null
        }
    }

    private fun unregisterNsdServiceInternal() {
        val manager = nsdManager
        val listener = nsdRegistrationListener
        nsdRegistrationListener = null
        registeredNsdServiceName = null
        if (manager != null && listener != null) {
            runCatching { manager.unregisterService(listener) }
        }
        if (nsdDiscoveryListener == null) releaseMulticastLock()
    }

    private fun stopNsdDiscoveryInternal() {
        val manager = nsdManager
        val listener = nsdDiscoveryListener
        nsdDiscoveryListener = null
        if (manager != null && listener != null) {
            runCatching { manager.stopServiceDiscovery(listener) }
        }
        if (nsdRegistrationListener == null) releaseMulticastLock()
    }

    private fun acquireMulticastLock(): Boolean = runCatching {
        val manager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            ?: return false
        val lock = multicastLock ?: manager.createMulticastLock("VelaSftp::mDNS").apply {
            setReferenceCounted(false)
            multicastLock = this
        }
        if (!lock.isHeld) lock.acquire()
        lock.isHeld
    }.getOrDefault(false)

    private fun releaseMulticastLock() {
        runCatching {
            multicastLock?.let { if (it.isHeld) it.release() }
        }
        multicastLock = null
    }

    // -------------------------------------------------------------------------
    // BLE Peer Discovery & Out-of-Band GATT Handshake
    // -------------------------------------------------------------------------

    @PluginMethod
    fun scanBlePeers(call: PluginCall) {
        val aliases = requiredBleScanAliases()
        val requiredStrings = permissionStringsForAliases(aliases)
        if (!PermissionHelper.hasPermissions(context, requiredStrings)) {
            if (!PermissionHelper.hasDefinedPermissions(context, requiredStrings)) {
                call.reject(
                    "Bluetooth scan permissions are missing from AndroidManifest.xml.",
                    "PERMISSION_UNDEFINED",
                )
                return
            }
            requestPermissionForAliases(aliases, call, "handleBleScanPermissions")
            return
        }
        executeBleScan(call)
    }

    @PermissionCallback
    private fun handleBleScanPermissions(call: PluginCall) {
        val requiredStrings = permissionStringsForAliases(requiredBleScanAliases())
        if (!PermissionHelper.hasPermissions(context, requiredStrings)) {
            call.reject(
                "Bluetooth Scan & Connect permissions are required to discover nearby Vela peers.",
                "PERMISSION_DENIED",
                buildPermissionStatusObject(),
            )
            return
        }
        executeBleScan(call)
    }

    @SuppressLint("MissingPermission")
    private fun executeBleScan(call: PluginCall) {
        val adapter = getBluetoothAdapterOrReject(call) ?: return
        val scanner = adapter.bluetoothLeScanner
        if (scanner == null) {
            call.reject("BLE scanner hardware is unavailable on this device.", "BLE_UNAVAILABLE")
            return
        }

        val durationMs = (call.getInt("durationMs", DEFAULT_BLE_SCAN_MS) ?: DEFAULT_BLE_SCAN_MS)
            .toLong()
            .coerceIn(1_500L, 15_000L)
        val includeAllDevices = call.getBoolean("includeAllDevices", false) ?: false

        stopBleScanInternal()
        discoveredBlePeers.clear()

        val finished = AtomicBoolean(false)
        val scanCallback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: BleScanResult) {
                recordBleScanResult(result)
            }

            override fun onBatchScanResults(results: MutableList<BleScanResult>) {
                for (result in results) {
                    recordBleScanResult(result)
                }
            }

            override fun onScanFailed(errorCode: Int) {
                if (finished.compareAndSet(false, true)) {
                    activeScanJob?.cancel()
                    stopBleScanInternal()
                    call.reject("BLE scan failed with error code $errorCode.", "BLE_SCAN_FAILED")
                }
            }
        }

        val filters = if (includeAllDevices) {
            emptyList()
        } else {
            listOf(
                ScanFilter.Builder()
                    .setServiceUuid(ParcelUuid(VELA_BLE_SERVICE_UUID))
                    .build(),
            )
        }

        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()

        activeScanner = scanner
        activeScanCallback = scanCallback

        try {
            scanner.startScan(filters, settings, scanCallback)
        } catch (sec: SecurityException) {
            stopBleScanInternal()
            call.reject(
                sec.message ?: "Missing Bluetooth scan permission.",
                "PERMISSION_DENIED",
                sec,
            )
            return
        } catch (err: Exception) {
            stopBleScanInternal()
            call.reject(err.message ?: "Unable to start BLE scan.", "BLE_SCAN_FAILED", err)
            return
        }

        activeScanJob = pluginScope.launch {
            delay(durationMs)
            if (finished.compareAndSet(false, true)) {
                stopBleScanInternal()
                val peerArray = JSArray()
                discoveredBlePeers.values
                    .sortedByDescending { it.rssi }
                    .forEach { peerArray.put(it.toJSObject()) }
                call.resolve(JSObject().apply { put("peers", peerArray) })
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun recordBleScanResult(result: BleScanResult) {
        val device = result.device ?: return
        val address = device.address ?: return
        val advertisedName = result.scanRecord?.deviceName?.takeIf { it.isNotBlank() }
        val deviceName = advertisedName
            ?: runCatching { device.name }.getOrNull()?.takeIf { it.isNotBlank() }
            ?: "Vela BLE Peer (${address.takeLast(5)})"
        val uuids = result.scanRecord?.serviceUuids?.map { it.uuid.toString() } ?: emptyList()

        val record = BlePeerRecord(
            address = address,
            name = deviceName,
            rssi = result.rssi,
            serviceUuids = uuids,
            lastSeenAt = System.currentTimeMillis(),
        )
        val isNewOrUpdated = discoveredBlePeers.put(address, record) == null
        if (isNewOrUpdated) {
            notifyListeners(EVENT_BLE_PEER_DISCOVERED, record.toJSObject())
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopBleScanInternal() {
        activeScanJob?.cancel()
        activeScanJob = null
        val scanner = activeScanner
        val callback = activeScanCallback
        activeScanner = null
        activeScanCallback = null
        if (scanner != null && callback != null) {
            runCatching { scanner.stopScan(callback) }
        }
    }

    @PluginMethod
    fun startBleAdvertise(call: PluginCall) {
        val aliases = requiredBleHandshakeAliases()
        val requiredStrings = permissionStringsForAliases(aliases)
        if (!PermissionHelper.hasPermissions(context, requiredStrings)) {
            if (!PermissionHelper.hasDefinedPermissions(context, requiredStrings)) {
                call.reject(
                    "Bluetooth permissions are missing from AndroidManifest.xml.",
                    "PERMISSION_UNDEFINED",
                )
                return
            }
            requestPermissionForAliases(aliases, call, "handleBleAdvertisePermissions")
            return
        }
        executeBleHandshake(call, forcedMode = "advertise")
    }

    @PermissionCallback
    private fun handleBleAdvertisePermissions(call: PluginCall) {
        val requiredStrings = permissionStringsForAliases(requiredBleHandshakeAliases())
        if (!PermissionHelper.hasPermissions(context, requiredStrings)) {
            call.reject(
                "Bluetooth Advertise & Connect permissions are required for BLE advertising.",
                "PERMISSION_DENIED",
                buildPermissionStatusObject(),
            )
            return
        }
        executeBleHandshake(call, forcedMode = "advertise")
    }

    @PluginMethod
    fun stopBleAdvertise(call: PluginCall) {
        stopBleHandshakeInternal()
        call.resolve(JSObject().apply { put("advertising", false) })
    }

    @PluginMethod
    fun startBleHandshake(call: PluginCall) {
        val aliases = requiredBleHandshakeAliases()
        val requiredStrings = permissionStringsForAliases(aliases)
        if (!PermissionHelper.hasPermissions(context, requiredStrings)) {
            if (!PermissionHelper.hasDefinedPermissions(context, requiredStrings)) {
                call.reject(
                    "Bluetooth permissions are missing from AndroidManifest.xml.",
                    "PERMISSION_UNDEFINED",
                )
                return
            }
            requestPermissionForAliases(aliases, call, "handleBleHandshakePermissions")
            return
        }
        executeBleHandshake(call)
    }

    @PermissionCallback
    private fun handleBleHandshakePermissions(call: PluginCall) {
        val requiredStrings = permissionStringsForAliases(requiredBleHandshakeAliases())
        if (!PermissionHelper.hasPermissions(context, requiredStrings)) {
            call.reject(
                "Bluetooth Scan, Connect, and Advertise permissions are required for BLE handshake.",
                "PERMISSION_DENIED",
                buildPermissionStatusObject(),
            )
            return
        }
        executeBleHandshake(call)
    }

    private fun executeBleHandshake(call: PluginCall, forcedMode: String? = null) {
        val adapter = getBluetoothAdapterOrReject(call) ?: return
        val deviceAddress = call.getString("deviceAddress")?.trim()?.takeIf { it.isNotEmpty() }
        val mode = forcedMode ?: call.getString("mode")?.lowercase()
            ?: if (deviceAddress != null) "connect" else "advertise"

        val localServiceStatus = TransferForegroundService.getActiveInstance()?.getLocalSftpServerStatus()
        val hostIp = call.getString("hostIp")?.trim()?.takeIf { it.isNotEmpty() }
            ?: resolveLocalIpv4Address()
        val sftpPort = call.getInt("sftpPort")
            ?: localServiceStatus?.port?.takeIf { it > 0 }
            ?: DEFAULT_SFTP_PORT
        val ephemeralPubKey = call.getString("ephemeralPubKey")?.trim()?.takeIf { it.isNotEmpty() }
            ?: getOrCreateEphemeralPublicKeyBase64()
        val username = call.getString("username")?.trim()?.takeIf { it.isNotEmpty() }
            ?: localServiceStatus?.username
            ?: DEFAULT_USERNAME
        val sessionToken = call.getString("sessionToken")?.trim()?.takeIf { it.isNotEmpty() }
            ?: localServiceStatus?.authToken?.takeIf { it.isNotEmpty() }
            ?: ""
        val deviceName = call.getString("deviceName")?.trim()?.takeIf { it.isNotEmpty() }
            ?: "${Build.MODEL} · Vela"
        val sessionCode = call.getString("sessionCode")?.trim() ?: ""

        val localPayloadJson = JSObject().apply {
            put("app", "vela-sftp")
            put("hostIp", hostIp)
            put("sftpPort", sftpPort)
            put("ephemeralPubKey", ephemeralPubKey)
            put("username", username)
            put("deviceName", deviceName)
            if (sessionToken.isNotEmpty()) put("sessionToken", sessionToken)
            if (sessionCode.isNotEmpty()) put("sessionCode", sessionCode)
        }
        localHandshakePayloadBytes = localPayloadJson.toString().toByteArray(Charsets.UTF_8)

        if (mode == "connect") {
            if (deviceAddress == null) {
                call.reject("deviceAddress is required for BLE connect handshake.", "INVALID_ARGUMENT")
                return
            }
            connectAndExchangeBleHandshake(
                call = call,
                adapter = adapter,
                deviceAddress = deviceAddress,
                localPayloadBytes = localHandshakePayloadBytes,
            )
        } else {
            startBleGattServerAndAdvertising(
                call = call,
                adapter = adapter,
                hostIp = hostIp,
                sftpPort = sftpPort,
                ephemeralPubKey = ephemeralPubKey,
                username = username,
                sessionToken = sessionToken,
                sessionCode = sessionCode,
            )
        }
    }

    @PluginMethod
    fun stopBleHandshake(call: PluginCall) {
        stopBleHandshakeInternal()
        call.resolve(JSObject().apply { put("advertising", false) })
    }

    @SuppressLint("MissingPermission")
    private fun startBleGattServerAndAdvertising(
        call: PluginCall,
        adapter: BluetoothAdapter,
        hostIp: String,
        sftpPort: Int,
        ephemeralPubKey: String,
        username: String,
        sessionToken: String,
        sessionCode: String,
    ) {
        val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val advertiser = adapter.bluetoothLeAdvertiser
        if (btManager == null || advertiser == null) {
            call.reject(
                "BLE peripheral advertising is not supported on this device.",
                "BLE_ADVERTISE_UNAVAILABLE",
            )
            return
        }

        stopBleHandshakeInternal()
        val finished = AtomicBoolean(false)

        val gattServerCallback = object : BluetoothGattServerCallback() {
            override fun onCharacteristicReadRequest(
                device: BluetoothDevice,
                requestId: Int,
                offset: Int,
                characteristic: BluetoothGattCharacteristic,
            ) {
                if (characteristic.uuid == VELA_BLE_HANDSHAKE_CHAR_UUID) {
                    val data = localHandshakePayloadBytes
                    val slice = if (offset >= data.size) {
                        ByteArray(0)
                    } else {
                        data.copyOfRange(offset, data.size)
                    }
                    activeGattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, slice)
                } else {
                    activeGattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_FAILURE, offset, null)
                }
            }

            override fun onCharacteristicWriteRequest(
                device: BluetoothDevice,
                requestId: Int,
                characteristic: BluetoothGattCharacteristic,
                preparedWrite: Boolean,
                responseNeeded: Boolean,
                offset: Int,
                value: ByteArray?,
            ) {
                if (characteristic.uuid != VELA_BLE_HANDSHAKE_CHAR_UUID) {
                    if (responseNeeded) {
                        activeGattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_FAILURE, offset, null)
                    }
                    return
                }
                val chunk = value ?: ByteArray(0)
                val key = device.address ?: "peer"
                if (preparedWrite || offset > 0) {
                    val buf = gattWriteBuffers.computeIfAbsent(key) { ByteArrayOutputStream() }
                    if (offset == 0) buf.reset()
                    buf.write(chunk)
                    if (responseNeeded) {
                        activeGattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, chunk)
                    }
                    if (!preparedWrite) {
                        val full = buf.toByteArray()
                        gattWriteBuffers.remove(key)
                        emitIncomingBleHandshake(device, full)
                    }
                } else {
                    if (responseNeeded) {
                        activeGattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, chunk)
                    }
                    emitIncomingBleHandshake(device, chunk)
                }
            }

            override fun onExecuteWrite(device: BluetoothDevice, requestId: Int, execute: Boolean) {
                val key = device.address ?: "peer"
                val buf = gattWriteBuffers.remove(key)
                activeGattServer?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
                if (execute && buf != null) {
                    emitIncomingBleHandshake(device, buf.toByteArray())
                }
            }
        }

        val gattServer = try {
            btManager.openGattServer(context, gattServerCallback)
        } catch (err: Exception) {
            call.reject(err.message ?: "Failed to open BLE GATT server.", "BLE_GATT_FAILED", err)
            return
        }

        if (gattServer == null) {
            call.reject("Unable to initialize BLE GATT server.", "BLE_GATT_FAILED")
            return
        }

        val service = BluetoothGattService(
            VELA_BLE_SERVICE_UUID,
            BluetoothGattService.SERVICE_TYPE_PRIMARY,
        )
        val handshakeChar = BluetoothGattCharacteristic(
            VELA_BLE_HANDSHAKE_CHAR_UUID,
            BluetoothGattCharacteristic.PROPERTY_READ or
                BluetoothGattCharacteristic.PROPERTY_WRITE or
                BluetoothGattCharacteristic.PROPERTY_NOTIFY,
            BluetoothGattCharacteristic.PERMISSION_READ or
                BluetoothGattCharacteristic.PERMISSION_WRITE,
        )
        service.addCharacteristic(handshakeChar)
        gattServer.addService(service)
        activeGattServer = gattServer

        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
            .setConnectable(true)
            .setTimeout(0)
            .build()

        val advertiseData = AdvertiseData.Builder()
            .setIncludeDeviceName(false)
            .addServiceUuid(ParcelUuid(VELA_BLE_SERVICE_UUID))
            .build()

        val scanResponse = AdvertiseData.Builder()
            .setIncludeDeviceName(true)
            .build()

        val advertiseCallback = object : AdvertiseCallback() {
            override fun onStartSuccess(settingsInEffect: AdvertiseSettings) {
                if (finished.compareAndSet(false, true)) {
                    call.resolve(
                        JSObject().apply {
                            put("mode", "advertise")
                            put("advertising", true)
                            put("hostIp", hostIp)
                            put("sftpPort", sftpPort)
                            put("ephemeralPubKey", ephemeralPubKey)
                            put("username", username)
                            put("sessionToken", sessionToken)
                            put("sessionCode", sessionCode)
                            put("serviceUuid", VELA_BLE_SERVICE_UUID.toString())
                        },
                    )
                }
            }

            override fun onStartFailure(errorCode: Int) {
                if (finished.compareAndSet(false, true)) {
                    stopBleHandshakeInternal()
                    call.reject(
                        "BLE advertising failed with error code $errorCode.",
                        "BLE_ADVERTISE_FAILED",
                    )
                }
            }
        }

        activeAdvertiser = advertiser
        activeAdvertiseCallback = advertiseCallback

        try {
            advertiser.startAdvertising(settings, advertiseData, scanResponse, advertiseCallback)
        } catch (err: Exception) {
            stopBleHandshakeInternal()
            if (finished.compareAndSet(false, true)) {
                call.reject(err.message ?: "Unable to start BLE advertising.", "BLE_ADVERTISE_FAILED", err)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun emitIncomingBleHandshake(device: BluetoothDevice, bytes: ByteArray) {
        val text = bytes.toString(Charsets.UTF_8).trim()
        val parsed = runCatching { JSObject(text) }.getOrNull() ?: return
        val address = device.address ?: ""
        val fallbackName = runCatching { device.name }.getOrNull() ?: "Vela BLE Peer"
        val payload = JSObject().apply {
            put("address", address)
            put("deviceName", parsed.optString("deviceName", fallbackName))
            put("hostIp", parsed.optString("hostIp", ""))
            put("sftpPort", parsed.optInt("sftpPort", DEFAULT_SFTP_PORT))
            put("ephemeralPubKey", parsed.optString("ephemeralPubKey", ""))
            put("username", parsed.optString("username", DEFAULT_USERNAME))
            put("sessionToken", parsed.optString("sessionToken", ""))
            put("sessionCode", parsed.optString("sessionCode", ""))
            put("serviceUuid", VELA_BLE_SERVICE_UUID.toString())
        }
        notifyListeners(EVENT_BLE_HANDSHAKE_RECEIVED, payload)
    }

    @SuppressLint("MissingPermission")
    private fun connectAndExchangeBleHandshake(
        call: PluginCall,
        adapter: BluetoothAdapter,
        deviceAddress: String,
        localPayloadBytes: ByteArray,
    ) {
        val remoteDevice = runCatching { adapter.getRemoteDevice(deviceAddress) }.getOrNull()
        if (remoteDevice == null) {
            call.reject("Invalid Bluetooth device address: $deviceAddress", "INVALID_ARGUMENT")
            return
        }

        runCatching {
            activeClientGatt?.disconnect()
            activeClientGatt?.close()
        }
        activeClientGatt = null

        val finished = AtomicBoolean(false)
        val timeoutJob = pluginScope.launch {
            delay(12_000L)
            if (finished.compareAndSet(false, true)) {
                runCatching {
                    activeClientGatt?.disconnect()
                    activeClientGatt?.close()
                }
                activeClientGatt = null
                call.reject(
                    "Timed out waiting for Vela BLE GATT handshake with $deviceAddress.",
                    "BLE_HANDSHAKE_TIMEOUT",
                )
            }
        }

        fun failGatt(gatt: BluetoothGatt?, code: String, message: String) {
            timeoutJob.cancel()
            runCatching {
                gatt?.disconnect()
                gatt?.close()
            }
            if (activeClientGatt === gatt) activeClientGatt = null
            if (finished.compareAndSet(false, true)) {
                call.reject(message, code)
            }
        }

        fun completeWithRemoteBytes(gatt: BluetoothGatt, raw: ByteArray) {
            timeoutJob.cancel()
            runCatching {
                gatt.disconnect()
                gatt.close()
            }
            if (activeClientGatt === gatt) activeClientGatt = null

            val jsonText = raw.toString(Charsets.UTF_8).trim()
            val parsed = runCatching { JSObject(jsonText) }.getOrNull()
            val hostIp = parsed?.optString("hostIp", "")?.trim().orEmpty()
            val sftpPort = parsed?.optInt("sftpPort", DEFAULT_SFTP_PORT) ?: DEFAULT_SFTP_PORT
            val ephemeralPubKey = parsed?.optString("ephemeralPubKey", "")?.trim().orEmpty()
            val sessionToken = parsed?.optString("sessionToken", "")?.trim().orEmpty()

            if (hostIp.isEmpty() || (ephemeralPubKey.isEmpty() && sessionToken.isEmpty())) {
                if (finished.compareAndSet(false, true)) {
                    call.reject(
                        "Remote BLE GATT characteristic did not return a valid { hostIp, sftpPort, sessionToken } payload.",
                        "BLE_HANDSHAKE_INVALID",
                    )
                }
                return
            }

            val deviceName = parsed?.optString("deviceName", "")?.takeIf { it.isNotBlank() }
                ?: runCatching { remoteDevice.name }.getOrNull()
                ?: "Vela BLE Peer"

            if (finished.compareAndSet(false, true)) {
                call.resolve(
                    JSObject().apply {
                        put("mode", "connect")
                        put("address", deviceAddress)
                        put("deviceName", deviceName)
                        put("hostIp", hostIp)
                        put("sftpPort", sftpPort)
                        put("ephemeralPubKey", ephemeralPubKey)
                        put("username", parsed?.optString("username", DEFAULT_USERNAME) ?: DEFAULT_USERNAME)
                        put("sessionToken", sessionToken)
                        put("sessionCode", parsed?.optString("sessionCode", "") ?: "")
                        put("serviceUuid", VELA_BLE_SERVICE_UUID.toString())
                    },
                )
            }
        }

        val gattCallback = object : BluetoothGattCallback() {
            private var wroteLocalPayload = false

            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    failGatt(gatt, "BLE_GATT_FAILED", "BLE GATT connection error (status=$status).")
                    return
                }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    val requestedMtu = runCatching { gatt.requestMtu(512) }.getOrDefault(false)
                    if (!requestedMtu) {
                        gatt.discoverServices()
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED && !finished.get()) {
                    failGatt(gatt, "BLE_GATT_DISCONNECTED", "Remote BLE peer disconnected before handshake completed.")
                }
            }

            override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
                gatt.discoverServices()
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    failGatt(gatt, "BLE_GATT_FAILED", "BLE service discovery failed (status=$status).")
                    return
                }
                val service = gatt.getService(VELA_BLE_SERVICE_UUID)
                val handshakeChar = service?.getCharacteristic(VELA_BLE_HANDSHAKE_CHAR_UUID)
                if (handshakeChar == null) {
                    failGatt(
                        gatt,
                        "VELA_GATT_NOT_FOUND",
                        "Remote device does not expose the Vela SFTP GATT service.",
                    )
                    return
                }

                if (localPayloadBytes.isNotEmpty() && !wroteLocalPayload) {
                    wroteLocalPayload = true
                    val startedWrite = writeCharacteristicCompat(gatt, handshakeChar, localPayloadBytes)
                    if (!startedWrite) {
                        // Fall back directly to reading remote endpoint metadata
                        gatt.readCharacteristic(handshakeChar)
                    }
                } else {
                    gatt.readCharacteristic(handshakeChar)
                }
            }

            override fun onCharacteristicWrite(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int,
            ) {
                gatt.readCharacteristic(characteristic)
            }

            override fun onCharacteristicRead(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                value: ByteArray,
                status: Int,
            ) {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    failGatt(gatt, "BLE_GATT_READ_FAILED", "Failed reading BLE handshake characteristic (status=$status).")
                    return
                }
                completeWithRemoteBytes(gatt, value)
            }

            @Deprecated("Deprecated in API 33")
            @Suppress("DEPRECATION")
            override fun onCharacteristicRead(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int,
            ) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    failGatt(gatt, "BLE_GATT_READ_FAILED", "Failed reading BLE handshake characteristic (status=$status).")
                    return
                }
                completeWithRemoteBytes(gatt, characteristic.value ?: ByteArray(0))
            }
        }

        @Suppress("DEPRECATION")
        try {
            activeClientGatt = remoteDevice.connectGatt(
                context,
                false,
                gattCallback,
                BluetoothDevice.TRANSPORT_LE,
            )
        } catch (err: Exception) {
            timeoutJob.cancel()
            if (finished.compareAndSet(false, true)) {
                call.reject(err.message ?: "Unable to connect to BLE GATT peer.", "BLE_GATT_FAILED", err)
            }
        }
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun writeCharacteristicCompat(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        bytes: ByteArray,
    ): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            gatt.writeCharacteristic(
                characteristic,
                bytes,
                BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT,
            ) == BluetoothStatusCodes.SUCCESS
        } else {
            characteristic.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
            characteristic.value = bytes
            gatt.writeCharacteristic(characteristic)
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopBleHandshakeInternal() {
        val advertiser = activeAdvertiser
        val advertiseCallback = activeAdvertiseCallback
        activeAdvertiser = null
        activeAdvertiseCallback = null
        if (advertiser != null && advertiseCallback != null) {
            runCatching { advertiser.stopAdvertising(advertiseCallback) }
        }
        runCatching { activeGattServer?.close() }
        activeGattServer = null
        runCatching {
            activeClientGatt?.disconnect()
            activeClientGatt?.close()
        }
        activeClientGatt = null
        gattWriteBuffers.clear()
    }

    private fun getBluetoothAdapterOrReject(call: PluginCall): BluetoothAdapter? {
        if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) {
            call.reject("Bluetooth Low Energy is not supported on this hardware.", "BLE_UNAVAILABLE")
            return null
        }
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val adapter = manager?.adapter
        if (adapter == null) {
            call.reject("Bluetooth adapter is unavailable.", "BLE_UNAVAILABLE")
            return null
        }
        if (!adapter.isEnabled) {
            call.reject("Bluetooth is turned off. Enable Bluetooth to discover nearby Vela peers.", "BLUETOOTH_DISABLED")
            return null
        }
        return adapter
    }

    private fun getOrCreateEphemeralPublicKeyBase64(): String {
        cachedEphemeralPubKeyBase64?.let { return it }
        val encoded = runCatching {
            val kpg = KeyPairGenerator.getInstance("EC")
            kpg.initialize(ECGenParameterSpec("secp256r1"))
            val pair = kpg.generateKeyPair()
            Base64.encodeToString(pair.public.encoded, Base64.NO_WRAP)
        }.getOrElse {
            val randomBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
            Base64.encodeToString(randomBytes, Base64.NO_WRAP)
        }
        cachedEphemeralPubKeyBase64 = encoded
        return encoded
    }

    // -------------------------------------------------------------------------
    // Android Scoped Storage Picker (ACTION_OPEN_DOCUMENT / ACTION_OPEN_DOCUMENT_TREE)
    // -------------------------------------------------------------------------

    @PluginMethod
    fun pickFiles(call: PluginCall) {
        val allowMultiple = call.getBoolean("allowMultiple", true) ?: true
        val intent = buildOpenDocumentsIntent(call.getArray("mimeTypes"), allowMultiple)
        val launcher = pickFilesLauncher
        if (launcher != null) {
            bridge.saveCall(call)
            pendingPickFilesCallId = call.callbackId
            launcher.launch(intent)
        } else {
            startActivityForResult(call, intent, "handleDocumentPickerResult")
        }
    }

    @PluginMethod
    fun pickReceiveFolder(call: PluginCall) {
        val intent = buildOpenTreeIntent()
        val launcher = pickReceiveFolderLauncher
        if (launcher != null) {
            bridge.saveCall(call)
            pendingPickFolderCallId = call.callbackId
            launcher.launch(intent)
        } else {
            startActivityForResult(call, intent, "handleDocumentPickerResult")
        }
    }

    @PluginMethod
    fun pickFilesOrFolder(call: PluginCall) {
        val mode = call.getString("mode", "files")?.lowercase() ?: "files"
        val allowMultiple = call.getBoolean("allowMultiple", true) ?: true

        if (mode == "folder") {
            val intent = buildOpenTreeIntent()
            val launcher = pickReceiveFolderLauncher
            if (launcher != null) {
                bridge.saveCall(call)
                pendingPickFolderCallId = call.callbackId
                launcher.launch(intent)
            } else {
                startActivityForResult(call, intent, "handleDocumentPickerResult")
            }
        } else {
            val intent = buildOpenDocumentsIntent(call.getArray("mimeTypes"), allowMultiple)
            val launcher = pickFilesLauncher
            if (launcher != null) {
                bridge.saveCall(call)
                pendingPickFilesCallId = call.callbackId
                launcher.launch(intent)
            } else {
                startActivityForResult(call, intent, "handleDocumentPickerResult")
            }
        }
    }

    private fun buildOpenTreeIntent(): Intent =
        Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
            )
        }

    private fun buildOpenDocumentsIntent(mimeArray: JSArray?, allowMultiple: Boolean): Intent {
        val mimeTypes = buildList {
            if (mimeArray != null) {
                for (i in 0 until mimeArray.length()) {
                    val value = mimeArray.optString(i).trim()
                    if (value.isNotEmpty()) add(value)
                }
            }
        }
        return Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (mimeTypes.size == 1) mimeTypes[0] else "*/*"
            if (mimeTypes.size > 1) {
                putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
            }
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple)
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
            )
        }
    }

    @ActivityCallback
    private fun handleDocumentPickerResult(call: PluginCall, result: ActivityResult) {
        val mode = call.getString("mode", "files")?.lowercase() ?: "files"
        processDocumentPickerResult(call, mode, result)
    }

    private fun processDocumentPickerResult(
        call: PluginCall,
        mode: String,
        result: ActivityResult,
    ) {
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            call.resolve(
                JSObject().apply {
                    put("cancelled", true)
                    put("mode", mode)
                    put("treeUri", JSON_NULL)
                    put("treeName", JSON_NULL)
                    put("files", JSArray())
                },
            )
            return
        }

        pluginScope.launch {
            try {
                val response = withContext(Dispatchers.IO) {
                    if (mode == "folder") {
                        val treeUri = data.data
                            ?: throw IllegalStateException("No folder URI was returned by the picker.")
                        persistUriPermissionQuietly(treeUri, data.flags)

                        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
                        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootDocId)
                        val treeName = queryDisplayName(rootDocUri) ?: "Selected Folder"
                        val collected = mutableListOf<JSObject>()
                        collectDocumentsFromTree(
                            treeUri = treeUri,
                            parentDocId = rootDocId,
                            relativePrefix = treeName,
                            out = collected,
                        )
                        JSObject().apply {
                            put("cancelled", false)
                            put("mode", "folder")
                            put("treeUri", treeUri.toString())
                            put("treeName", treeName)
                            put("files", JSArray(collected))
                        }
                    } else {
                        val uris = mutableListOf<Uri>()
                        val clip = data.clipData
                        if (clip != null && clip.itemCount > 0) {
                            for (i in 0 until clip.itemCount) {
                                clip.getItemAt(i)?.uri?.let { uris += it }
                            }
                        } else {
                            data.data?.let { uris += it }
                        }
                        val collected = uris.map { uri ->
                            persistUriPermissionQuietly(uri, data.flags)
                            buildDocumentJSObject(uri = uri)
                        }
                        JSObject().apply {
                            put("cancelled", false)
                            put("mode", "files")
                            put("treeUri", JSON_NULL)
                            put("treeName", JSON_NULL)
                            put("files", JSArray(collected))
                        }
                    }
                }
                call.resolve(response)
            } catch (err: Exception) {
                call.reject(err.message ?: "Unable to read picked documents.", "DOCUMENT_PICKER_FAILED", err)
            }
        }
    }

    private fun persistUriPermissionQuietly(uri: Uri, intentFlags: Int) {
        val takeFlags = (intentFlags and
            (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION))
            .let { if (it == 0) Intent.FLAG_GRANT_READ_URI_PERMISSION else it }
        runCatching {
            context.contentResolver.takePersistableUriPermission(uri, takeFlags)
        }.onFailure {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
            }
        }
    }

    private fun collectDocumentsFromTree(
        treeUri: Uri,
        parentDocId: String,
        relativePrefix: String,
        out: MutableList<JSObject>,
    ) {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
        )

        context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
            val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
            val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)

            while (cursor.moveToNext()) {
                val docId = if (idIdx >= 0) cursor.getString(idIdx) else continue
                val name = if (nameIdx >= 0 && !cursor.isNull(nameIdx)) cursor.getString(nameIdx) else docId
                val mime = if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) {
                    cursor.getString(mimeIdx)
                } else {
                    "application/octet-stream"
                }
                val size = if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    cursor.getLong(sizeIdx).coerceAtLeast(0L)
                } else {
                    0L
                }
                val relPath = "$relativePrefix/$name"
                if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                    collectDocumentsFromTree(treeUri, docId, relPath, out)
                } else {
                    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                    out += JSObject().apply {
                        put("uri", docUri.toString())
                        put("name", name)
                        put("relativePath", relPath)
                        put("size", size)
                        put("mimeType", mime)
                    }
                }
            }
        }
    }

    private fun buildDocumentJSObject(uri: Uri): JSObject {
        var displayName = uri.lastPathSegment ?: "document.bin"
        var size = 0L

        runCatching {
            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        displayName = cursor.getString(nameIdx)
                    }
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        size = cursor.getLong(sizeIdx).coerceAtLeast(0L)
                    }
                }
            }
        }

        val mimeType = context.contentResolver.getType(uri) ?: "application/octet-stream"
        return JSObject().apply {
            put("uri", uri.toString())
            put("name", displayName)
            put("relativePath", displayName)
            put("size", size)
            put("mimeType", mimeType)
        }
    }

    private fun queryDisplayName(uri: Uri): String? {
        return runCatching {
            context.contentResolver.query(
                uri,
                arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    if (idx >= 0 && !cursor.isNull(idx)) cursor.getString(idx) else null
                } else {
                    null
                }
            }
        }.getOrNull()
    }

    // -------------------------------------------------------------------------
    // Wi-Fi 5+ Verification & Direct SFTP Transfers
    // -------------------------------------------------------------------------

    @PluginMethod
    fun checkWifiLink(call: PluginCall) {
        val strictWifi5Plus = call.getBoolean("strictWifi5Plus", true) ?: true
        val status = inspectWifiLink()
        val payload = status.toJSObject()

        if (strictWifi5Plus && (!status.connected || !status.isWifi5OrHigher)) {
            call.reject(
                status.rejectReason ?: "Wi-Fi 5 (802.11ac) or newer on 5/6 GHz is required.",
                "WIFI_5_REQUIRED",
                payload,
            )
            return
        }
        call.resolve(payload)
    }

    @PluginMethod
    fun startSftpTransfer(call: PluginCall) {
        val host = call.getString("host")?.trim()
        if (host.isNullOrEmpty()) {
            call.reject("Missing required SFTP host.", "INVALID_ARGUMENT")
            return
        }
        val remotePath = call.getString("remotePath")?.trim()
        if (remotePath.isNullOrEmpty()) {
            call.reject("Missing required SFTP remotePath.", "INVALID_ARGUMENT")
            return
        }

        val strictWifi5Plus = call.getBoolean("strictWifi5Plus", true) ?: true
        if (strictWifi5Plus) {
            val link = inspectWifiLink()
            if (!link.connected || !link.isWifi5OrHigher) {
                call.reject(
                    link.rejectReason ?: "Strict Wi-Fi 5+ policy blocked transfer on ${link.wifiStandard}.",
                    "WIFI_5_REQUIRED",
                    link.toJSObject(),
                )
                return
            }
        }

        val port = call.getInt("port", DEFAULT_SFTP_PORT) ?: DEFAULT_SFTP_PORT
        val username = call.getString("username")?.takeIf { it.isNotBlank() } ?: DEFAULT_USERNAME
        val password = call.getString("password")
        val privateKey = call.getString("privateKey")
        val passphrase = call.getString("passphrase")
        val direction = call.getString("direction")?.lowercase()?.takeIf {
            (it == "upload") || (it == "download")
        } ?: "upload"
        val localPath = call.getString("localPath")
        val fileName = call.getString("fileName")
        val dataBase64 = call.getString("dataBase64")
        val transferId = call.getString("transferId")?.takeIf { it.isNotBlank() }
            ?: UUID.randomUUID().toString()
        val totalBytesHint = call.data.optLong("totalBytes", 0L).coerceAtLeast(0L)

        val request = TransferForegroundService.SftpTransferRequest(
            transferId = transferId,
            host = host,
            port = port,
            username = username,
            password = password,
            privateKey = privateKey,
            passphrase = passphrase,
            direction = direction,
            localPath = localPath,
            remotePath = remotePath,
            fileName = fileName,
            dataBase64 = dataBase64,
            totalBytesHint = totalBytesHint,
        )

        pluginScope.launch {
            try {
                val service = TransferForegroundService.ensureStarted(
                    context = context,
                    title = "Vela SFTP",
                    text = if (direction == "download") "Preparing download…" else "Preparing upload…",
                )
                val result = service.executeSftpTransfer(request)
                call.resolve(
                    JSObject().apply {
                        put("success", true)
                        put("transferId", result.transferId)
                        put("fileName", result.fileName)
                        put("remotePath", result.remotePath)
                        put("localPath", result.localPath)
                        put("bytesTransferred", result.bytesTransferred)
                        put("totalBytes", result.totalBytes)
                        put("averageSpeedMbps", result.averageSpeedMbps)
                        put("durationMs", result.durationMs)
                    },
                )
            } catch (cancelled: CancellationException) {
                call.reject("SFTP transfer cancelled.", "TRANSFER_CANCELLED", cancelled)
            } catch (err: Throwable) {
                call.reject(
                    err.message ?: "Native SFTP transfer failed.",
                    "SFTP_TRANSFER_FAILED",
                    Exception(err.message ?: err.toString(), err),
                )
            }
        }
    }

    @PluginMethod
    fun cancelSftpTransfer(call: PluginCall) {
        val transferId = call.getString("transferId")?.trim()
        if (transferId.isNullOrEmpty()) {
            call.reject("Missing transferId.", "INVALID_ARGUMENT")
            return
        }
        val cancelled = TransferForegroundService.getActiveInstance()?.cancelSftpTransfer(transferId) ?: false
        call.resolve(JSObject().apply { put("cancelled", cancelled) })
    }

    @PluginMethod
    fun sendFilesSftp(call: PluginCall) {
        val host = call.getString("host")?.trim()
        if (host.isNullOrEmpty()) {
            call.reject("Missing required SFTP host.", "INVALID_ARGUMENT")
            return
        }

        val fileUrisArray = call.getArray("fileUris")
        if (fileUrisArray == null || fileUrisArray.length() == 0) {
            call.reject("At least one file URI must be provided in fileUris.", "INVALID_ARGUMENT")
            return
        }

        val strictWifi5Plus = call.getBoolean("strictWifi5Plus", true) ?: true
        if (strictWifi5Plus) {
            val link = inspectWifiLink()
            if (!link.connected || !link.isWifi5OrHigher) {
                call.reject(
                    link.rejectReason ?: "Strict Wi-Fi 5+ policy blocked SFTP send on ${link.wifiStandard}.",
                    "WIFI_5_REQUIRED",
                    link.toJSObject(),
                )
                return
            }
        }

        val port = call.getInt("port", DEFAULT_SFTP_PORT) ?: DEFAULT_SFTP_PORT
        val username = call.getString("username")?.takeIf { it.isNotBlank() } ?: DEFAULT_USERNAME
        val passwordOrKey = call.getString("passwordOrKey")
            ?: call.getString("password")
            ?: call.getString("privateKey")
        val remoteDir = call.getString("remoteDir")?.trim()?.takeIf { it.isNotEmpty() } ?: "/VelaDrops"

        val items = mutableListOf<TransferForegroundService.SftpBatchFileItem>()
        for (i in 0 until fileUrisArray.length()) {
            val rawObj = fileUrisArray.optJSONObject(i)
            if (rawObj != null) {
                val uriStr = rawObj.optString("uri", rawObj.optString("localPath", "")).trim()
                if (uriStr.isEmpty()) continue
                items += TransferForegroundService.SftpBatchFileItem(
                    transferId = rawObj.optString("transferId", "").takeIf { it.isNotBlank() }
                        ?: UUID.randomUUID().toString(),
                    uriOrPath = uriStr,
                    fileName = rawObj.optString("fileName", rawObj.optString("name", ""))
                        .takeIf { it.isNotBlank() },
                    relativePath = rawObj.optString("relativePath", "").takeIf { it.isNotBlank() },
                    totalBytesHint = rawObj.optLong("totalBytes", rawObj.optLong("size", 0L)).coerceAtLeast(0L),
                )
            } else {
                val uriStr = fileUrisArray.optString(i, "").trim()
                if (uriStr.isEmpty()) continue
                items += TransferForegroundService.SftpBatchFileItem(
                    transferId = UUID.randomUUID().toString(),
                    uriOrPath = uriStr,
                    fileName = null,
                    relativePath = null,
                    totalBytesHint = 0L,
                )
            }
        }

        if (items.isEmpty()) {
            call.reject("No valid file URIs found in fileUris.", "INVALID_ARGUMENT")
            return
        }

        val batchId = call.getString("transferId")?.takeIf { it.isNotBlank() }
            ?: UUID.randomUUID().toString()

        val request = TransferForegroundService.SftpBatchRequest(
            batchId = batchId,
            host = host,
            port = port,
            username = username,
            passwordOrKey = passwordOrKey,
            remoteDir = remoteDir,
            files = items,
        )

        pluginScope.launch {
            try {
                val service = TransferForegroundService.ensureStarted(
                    context = context,
                    title = "Vela SFTP",
                    text = "Connecting to $host:$port…",
                )
                val result = service.executeBatchSftpSend(request)
                val transferredArray = JSArray()
                for (f in result.transferredFiles) {
                    transferredArray.put(
                        JSObject().apply {
                            put("transferId", f.transferId)
                            put("fileName", f.fileName)
                            put("remotePath", f.remotePath)
                            put("localPath", f.localPath)
                            put("bytesTransferred", f.bytesTransferred)
                            put("totalBytes", f.totalBytes)
                            put("averageSpeedMbps", f.averageSpeedMbps)
                            put("durationMs", f.durationMs)
                        },
                    )
                }
                call.resolve(
                    JSObject().apply {
                        put("success", true)
                        put("filesSent", result.filesSent)
                        put("totalBytesTransferred", result.totalBytesTransferred)
                        put("averageSpeedMbps", result.averageSpeedMbps)
                        put("durationMs", result.durationMs)
                        put("screenLockedDuringTransfer", result.screenLockedDuringTransfer)
                        put("wakeLockHeldDuringTransfer", result.wakeLockHeldDuringTransfer)
                        put("wifiLockHeldDuringTransfer", result.wifiLockHeldDuringTransfer)
                        put("foregroundServiceActive", result.foregroundServiceActive)
                        put("transferredFiles", transferredArray)
                    },
                )
            } catch (cancelled: CancellationException) {
                call.reject("SFTP send cancelled.", "TRANSFER_CANCELLED", cancelled)
            } catch (err: Throwable) {
                call.reject(
                    err.message ?: "Native SFTP batch send failed.",
                    "SFTP_TRANSFER_FAILED",
                    Exception(err.message ?: err.toString(), err),
                )
            }
        }
    }

    @PluginMethod
    fun startSftpServer(call: PluginCall) {
        startSftpServerInternal(call, generateUsernameByDefault = true)
    }

    @PluginMethod
    fun stopSftpServer(call: PluginCall) {
        unregisterNsdServiceInternal()
        TransferForegroundService.getActiveInstance()?.stopLocalSftpServer()
        call.resolve(JSObject().apply { put("running", false) })
    }

    @PluginMethod
    fun startLocalSftpServer(call: PluginCall) {
        startSftpServerInternal(call, generateUsernameByDefault = false)
    }

    @PluginMethod
    fun stopLocalSftpServer(call: PluginCall) {
        stopSftpServer(call)
    }

    private fun startSftpServerInternal(call: PluginCall, generateUsernameByDefault: Boolean) {
        val strictWifi5Plus = call.getBoolean("strictWifi5Plus", false) ?: false
        val link = inspectWifiLink()
        if (strictWifi5Plus && (!link.connected || !link.isWifi5OrHigher)) {
            call.reject(
                link.rejectReason ?: "Strict Wi-Fi 5+ policy blocked starting SFTP server.",
                "WIFI_5_REQUIRED",
                link.toJSObject(),
            )
            return
        }

        val port = call.getInt("port", DEFAULT_SFTP_PORT) ?: DEFAULT_SFTP_PORT
        val username = call.getString("username")?.takeIf { it.isNotBlank() }
            ?: if (generateUsernameByDefault) generateEphemeralUsername() else DEFAULT_USERNAME
        val authToken = call.getString("authToken")?.takeIf { it.isNotBlank() }
            ?: call.getString("password")?.takeIf { it.isNotBlank() }
            ?: generateEphemeralPassword()
        val authorizedPublicKey = call.getString("authorizedPublicKey")?.takeIf { it.isNotBlank() }
        val rootDirectory = call.getString("rootUri")?.takeIf { it.isNotBlank() }
            ?: call.getString("rootDirectory")
        val advertisedName = call.getString("deviceName")?.takeIf { it.isNotBlank() }
            ?: "${Build.MODEL} (Android)"

        val config = TransferForegroundService.LocalSftpServerConfig(
            port = port,
            username = username,
            password = authToken,
            rootDirectory = rootDirectory,
            authorizedPublicKey = authorizedPublicKey,
        )

        pluginScope.launch {
            try {
                val service = TransferForegroundService.ensureStarted(
                    context = context,
                    title = "Vela Receive Mode (SFTP Server)",
                    text = "Starting SFTP server on port $port…",
                )
                val status = service.startLocalSftpServer(config)
                val localIp = resolveLocalIpv4Address()
                registerNsdServiceInternal(
                    hostIp = localIp,
                    port = status.port,
                    deviceName = advertisedName,
                    wifi5Capable = link.isWifi5OrHigher,
                )
                call.resolve(
                    JSObject().apply {
                        put("running", status.running)
                        put("hostIp", localIp)
                        put("host", localIp)
                        put("port", status.port)
                        put("username", status.username)
                        put("authToken", status.authToken)
                        put("password", status.authToken)
                        put("rootDirectory", status.rootDirectory)
                        put("fingerprint", status.fingerprint)
                        put("safTreeUri", status.safTreeUri ?: JSON_NULL)
                    },
                )
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (err: Throwable) {
                call.reject(
                    err.message ?: "Unable to start local SFTP server.",
                    "SFTP_SERVER_FAILED",
                    Exception(err.message ?: err.toString(), err),
                )
            }
        }
    }

    @PluginMethod
    fun getLocalSftpServerStatus(call: PluginCall) {
        val status = TransferForegroundService.getActiveInstance()?.getLocalSftpServerStatus()
        val localIp = resolveLocalIpv4Address()
        call.resolve(
            JSObject().apply {
                put("running", status?.running ?: false)
                put("hostIp", localIp)
                put("host", localIp)
                put("port", status?.port ?: 0)
                put("username", status?.username ?: DEFAULT_USERNAME)
                put("authToken", status?.authToken ?: "")
                put("password", status?.authToken ?: "")
                put("rootDirectory", status?.rootDirectory ?: "")
                put("fingerprint", status?.fingerprint ?: "")
                put("safTreeUri", status?.safTreeUri ?: JSON_NULL)
            },
        )
    }

    @PluginMethod
    fun stageTempFileChunk(call: PluginCall) {
        val fileId = call.getString("fileId")?.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val dataBase64 = call.getString("dataBase64")
        val append = call.getBoolean("append", false) ?: false
        if (fileId.isNullOrBlank() || dataBase64 == null) {
            call.reject("fileId and dataBase64 are required.", "INVALID_ARGUMENT")
            return
        }

        pluginScope.launch {
            try {
                val path = withContext(Dispatchers.IO) {
                    val stageDir = File(context.cacheDir, "sftp-stage").apply { mkdirs() }
                    val target = File(stageDir, fileId)
                    val bytes = Base64.decode(dataBase64, Base64.DEFAULT)
                    FileOutputStream(target, append).use { fos ->
                        fos.write(bytes)
                    }
                    target.absolutePath
                }
                call.resolve(JSObject().apply { put("localPath", path) })
            } catch (err: Exception) {
                call.reject(err.message ?: "Failed to stage file chunk.", "STAGE_FAILED", err)
            }
        }
    }

    @PluginMethod
    fun deleteTempFile(call: PluginCall) {
        val localPath = call.getString("localPath")?.trim()
        if (localPath.isNullOrEmpty()) {
            call.resolve(JSObject().apply { put("deleted", false) })
            return
        }
        pluginScope.launch {
            val deleted = withContext(Dispatchers.IO) {
                val stageRoot = File(context.cacheDir, "sftp-stage").canonicalPath
                val target = File(localPath)
                target.canonicalPath.startsWith(stageRoot) && target.exists() && target.delete()
            }
            call.resolve(JSObject().apply { put("deleted", deleted) })
        }
    }

    // -------------------------------------------------------------------------
    // Built-In Self-Test & Diagnostics Helpers
    // -------------------------------------------------------------------------

    @PluginMethod
    fun probeSftpEndpoint(call: PluginCall) {
        val host = call.getString("host")?.trim()
        if (host.isNullOrEmpty()) {
            call.reject("Missing SFTP host to probe.", "INVALID_ARGUMENT")
            return
        }
        val port = call.getInt("port", DEFAULT_SFTP_PORT) ?: DEFAULT_SFTP_PORT
        val username = call.getString("username")?.trim()?.takeIf { it.isNotEmpty() }
        val passwordOrKey = call.getString("passwordOrKey")
            ?: call.getString("password")
            ?: call.getString("privateKey")
        val timeoutMs = (call.getInt("timeoutMs", 6_000) ?: 6_000).coerceIn(1_500, 20_000)

        pluginScope.launch {
            try {
                val probe = TransferForegroundService.probeSftpEndpoint(
                    context = context,
                    host = host,
                    port = port,
                    username = username,
                    passwordOrKey = passwordOrKey,
                    timeoutMs = timeoutMs,
                )
                call.resolve(
                    JSObject().apply {
                        put("host", probe.host)
                        put("port", probe.port)
                        put("reachable", probe.reachable)
                        put("authenticated", probe.authenticated)
                        put("sftpSubsystemOk", probe.sftpSubsystemOk)
                        put("rttMs", probe.rttMs)
                        put("fingerprint", probe.fingerprint)
                        put("error", probe.error ?: JSON_NULL)
                    },
                )
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (err: Throwable) {
                call.reject(
                    err.message ?: "SFTP endpoint probe failed.",
                    "SFTP_PROBE_FAILED",
                    Exception(err.message ?: err.toString(), err),
                )
            }
        }
    }

    @PluginMethod
    fun createDiagnosticFile(call: PluginCall) {
        val sizeMb = (call.getInt("sizeMb", 55) ?: 55).coerceIn(1, 500)
        val rawName = call.getString("fileName")?.trim()?.takeIf { it.isNotEmpty() }
            ?: "vela-selftest-${sizeMb}mb.bin"
        val fileName = rawName.replace(Regex("[^a-zA-Z0-9._-]"), "_")

        pluginScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val diagDir = File(context.cacheDir, "diag").apply { mkdirs() }
                    val target = File(diagDir, fileName)
                    val totalBytes = sizeMb.toLong() * 1024L * 1024L
                    val block = ByteArray(64 * 1024) { idx ->
                        ((idx * 31 + 17) and 0xFF).toByte()
                    }
                    val digest = MessageDigest.getInstance("SHA-256")
                    var written = 0L
                    BufferedOutputStream(FileOutputStream(target), 64 * 1024).use { out ->
                        while (written < totalBytes) {
                            val toWrite = minOf(block.size.toLong(), totalBytes - written).toInt()
                            // Vary first 4 bytes per block so payload isn't trivially uniform
                            val seq = (written ushr 16).toInt()
                            block[0] = (seq and 0xFF).toByte()
                            block[1] = ((seq ushr 8) and 0xFF).toByte()
                            out.write(block, 0, toWrite)
                            digest.update(block, 0, toWrite)
                            written += toWrite
                        }
                        out.flush()
                    }
                    val shaHex = digest.digest().joinToString("") { "%02x".format(it) }
                    JSObject().apply {
                        put("fileName", target.name)
                        put("filePath", target.absolutePath)
                        put("uri", Uri.fromFile(target).toString())
                        put("sizeBytes", written)
                        put("sha256", shaHex)
                    }
                }
                call.resolve(result)
            } catch (err: Exception) {
                call.reject(
                    err.message ?: "Failed to generate diagnostic payload.",
                    "DIAGNOSTIC_FILE_FAILED",
                    err,
                )
            }
        }
    }

    @PluginMethod
    fun deleteDiagnosticFile(call: PluginCall) {
        val localPath = call.getString("filePath")?.trim()
            ?: call.getString("localPath")?.trim()
        if (localPath.isNullOrEmpty()) {
            call.resolve(JSObject().apply { put("deleted", false) })
            return
        }
        pluginScope.launch {
            val deleted = withContext(Dispatchers.IO) {
                val cleanPath = if (localPath.startsWith("file://")) {
                    Uri.parse(localPath).path ?: localPath.removePrefix("file://")
                } else {
                    localPath
                }
                val diagRoot = File(context.cacheDir, "diag").canonicalPath
                val target = File(cleanPath)
                target.canonicalPath.startsWith(diagRoot) && target.exists() && target.delete()
            }
            call.resolve(JSObject().apply { put("deleted", deleted) })
        }
    }

    @PluginMethod
    fun getDiagnosticsRuntimeState(call: PluginCall) {
        val appContext = context.applicationContext
        val powerManager = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val keyguardManager = appContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        val health = TransferForegroundService.getActiveInstance()?.getServiceHealth()
        val ignoringDoze = powerManager?.isIgnoringBatteryOptimizations(appContext.packageName) ?: false

        call.resolve(
            JSObject().apply {
                put("screenInteractive", powerManager?.isInteractive ?: true)
                put("keyguardLocked", keyguardManager?.isKeyguardLocked ?: false)
                put("ignoringBatteryOptimizations", ignoringDoze)
                put("foregroundServiceRunning", health?.running ?: false)
                put("foregroundActive", health?.foregroundActive ?: false)
                put("wakeLockHeld", health?.wakeLockHeld ?: false)
                put("wifiLockHeld", health?.wifiLockHeld ?: false)
                put("activeTransfers", health?.activeTransfers ?: 0)
                put("sftpServerRunning", health?.sftpServerRunning ?: false)
                put("sftpServerPort", health?.sftpServerPort ?: 0)
                put("startedAtMs", health?.startedAtMs ?: 0L)
            },
        )
    }

    private data class WifiLinkStatus(
        val connected: Boolean,
        val localIp: String,
        val frequencyMhz: Int,
        val linkSpeedMbps: Int,
        val wifiStandard: String,
        val isWifi5OrHigher: Boolean,
        val rejectReason: String?,
    ) {
        fun toJSObject(): JSObject = JSObject().apply {
            put("connected", connected)
            put("localIp", localIp)
            put("frequencyMhz", frequencyMhz)
            put("linkSpeedMbps", linkSpeedMbps)
            put("wifiStandard", wifiStandard)
            put("isWifi5OrHigher", isWifi5OrHigher)
        }
    }

    @Suppress("DEPRECATION")
    private fun inspectWifiLink(): WifiLinkStatus {
        val appContext = context.applicationContext
        val connectivityManager = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val wifiManager = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager

        val activeNetwork = connectivityManager?.activeNetwork
        val capabilities = activeNetwork?.let { connectivityManager.getNetworkCapabilities(it) }

        if (capabilities == null) {
            return WifiLinkStatus(
                connected = false,
                localIp = "",
                frequencyMhz = 0,
                linkSpeedMbps = 0,
                wifiStandard = "disconnected",
                isWifi5OrHigher = false,
                rejectReason = "No active network connection. Connect to a 5 GHz / 6 GHz Wi-Fi 5+ network.",
            )
        }

        if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
            val kbps = capabilities.linkDownstreamBandwidthKbps.coerceAtLeast(0)
            val mbps = if (kbps > 0) (kbps / 1000).coerceAtLeast(100) else 1000
            return WifiLinkStatus(
                connected = true,
                localIp = resolveLocalIpv4Address(),
                frequencyMhz = 0,
                linkSpeedMbps = mbps,
                wifiStandard = "ethernet",
                isWifi5OrHigher = true,
                rejectReason = null,
            )
        }

        val hasWifi = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
        if (!hasWifi) {
            val isCellular = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
            return WifiLinkStatus(
                connected = false,
                localIp = "",
                frequencyMhz = 0,
                linkSpeedMbps = 0,
                wifiStandard = if (isCellular) "cellular" else "disconnected",
                isWifi5OrHigher = false,
                rejectReason = if (isCellular) {
                    "Cellular data is blocked under strict Wi-Fi 5+ mode. Connect to a 5 GHz / 6 GHz Wi-Fi access point."
                } else {
                    "Wi-Fi is not connected. Join a 5 GHz / 6 GHz Wi-Fi 5 (802.11ac) or newer network."
                },
            )
        }

        val wifiInfo: WifiInfo? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            (capabilities.transportInfo as? WifiInfo) ?: wifiManager?.connectionInfo
        } else {
            wifiManager?.connectionInfo
        }

        val frequencyMhz = (wifiInfo?.frequency ?: 0).coerceAtLeast(0)
        val linkSpeedMbps = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && wifiInfo != null) {
            maxOf(wifiInfo.linkSpeed, wifiInfo.txLinkSpeedMbps, wifiInfo.rxLinkSpeedMbps).coerceAtLeast(0)
        } else {
            (wifiInfo?.linkSpeed ?: 0).coerceAtLeast(0)
        }

        val wifiStandard = resolveWifiStandardString(wifiInfo, frequencyMhz, linkSpeedMbps)
        val is24Ghz = frequencyMhz in 1..4899
        val isLegacyStandard = wifiStandard == "802.11n" ||
            wifiStandard == "802.11g" ||
            wifiStandard == "legacy" ||
            wifiStandard == "cellular" ||
            wifiStandard == "disconnected"

        val isWifi5OrHigher = !is24Ghz && !isLegacyStandard &&
            (wifiStandard in MODERN_STANDARDS || frequencyMhz >= 4900)

        val rejectReason = when {
            is24Ghz -> "2.4 GHz Wi-Fi ($frequencyMhz MHz · $wifiStandard) is rejected in strict Wi-Fi 5+ mode. Switch to a 5 GHz or 6 GHz SSID."
            isLegacyStandard -> "Legacy $wifiStandard link is rejected in strict Wi-Fi 5+ mode. Connect to Wi-Fi 5 (802.11ac) or newer."
            !isWifi5OrHigher -> "Unable to verify Wi-Fi 5 (802.11ac) or newer link."
            else -> null
        }

        return WifiLinkStatus(
            connected = true,
            localIp = resolveLocalIpv4Address(),
            frequencyMhz = frequencyMhz,
            linkSpeedMbps = linkSpeedMbps,
            wifiStandard = wifiStandard,
            isWifi5OrHigher = isWifi5OrHigher,
            rejectReason = rejectReason,
        )
    }

    private fun resolveWifiStandardString(
        wifiInfo: WifiInfo?,
        frequencyMhz: Int,
        linkSpeedMbps: Int,
    ): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && wifiInfo != null) {
            when (wifiInfo.wifiStandard) {
                ScanResult.WIFI_STANDARD_11BE -> return "802.11be"
                ScanResult.WIFI_STANDARD_11AX -> return "802.11ax"
                ScanResult.WIFI_STANDARD_11AC -> return "802.11ac"
                ScanResult.WIFI_STANDARD_11N -> return "802.11n"
                ScanResult.WIFI_STANDARD_LEGACY -> return "802.11g"
                else -> Unit
            }
        }
        return when {
            frequencyMhz >= 5925 -> "802.11ax"
            frequencyMhz >= 4900 -> if (linkSpeedMbps >= 900) "802.11ax" else "802.11ac"
            frequencyMhz in 2400..2500 -> if (linkSpeedMbps in 1..54) "802.11g" else "802.11n"
            linkSpeedMbps >= 1000 -> "802.11ax"
            linkSpeedMbps >= 400 -> "802.11ac"
            else -> "802.11n"
        }
    }

    private fun resolveLocalIpv4Address(): String {
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val activeNetwork = cm?.activeNetwork
        val linkProps = activeNetwork?.let { cm.getLinkProperties(it) }
        if (linkProps != null) {
            for (linkAddr in linkProps.linkAddresses) {
                val addr = linkAddr.address
                if (addr is Inet4Address && !addr.isLoopbackAddress) {
                    addr.hostAddress?.let { return it }
                }
            }
        }

        val interfaces = runCatching { NetworkInterface.getNetworkInterfaces() }.getOrNull()
        if (interfaces != null) {
            var fallback: String? = null
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                if (!iface.isUp || iface.isLoopback) continue
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val hostAddress = addr.hostAddress ?: continue
                        if (iface.name.startsWith("wlan") || iface.name.startsWith("eth")) {
                            return hostAddress
                        }
                        if (fallback == null) {
                            fallback = hostAddress
                        }
                    }
                }
            }
            fallback?.let { return it }
        }
        return "127.0.0.1"
    }

    private fun generateEphemeralUsername(): String {
        val chars = "abcdefghjkmnpqrstuvwxyz23456789"
        val rng = SecureRandom()
        return "vela-" + buildString(6) {
            repeat(6) {
                append(chars[rng.nextInt(chars.length)])
            }
        }
    }

    private fun generateEphemeralPassword(): String {
        val chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
        val rng = SecureRandom()
        return buildString(12) {
            repeat(12) {
                append(chars[rng.nextInt(chars.length)])
            }
        }
    }

    companion object {
        private const val EVENT_TRANSFER_PROGRESS = "transferProgress"
        private const val EVENT_PEER_DISCOVERED = "peerDiscovered"
        private const val EVENT_PEER_FOUND = "peerFound"
        private const val EVENT_PEER_LOST = "peerLost"
        private const val EVENT_BLE_PEER_DISCOVERED = "blePeerDiscovered"
        private const val EVENT_BLE_HANDSHAKE_RECEIVED = "bleHandshakeReceived"

        private const val NSD_SERVICE_TYPE = "_velasftp._tcp."
        private const val DEFAULT_SFTP_PORT = 2222
        private const val DEFAULT_USERNAME = "vela"
        private const val DEFAULT_BLE_SCAN_MS = 4500

        const val PERM_BLUETOOTH_SCAN = "bluetoothScan"
        const val PERM_BLUETOOTH_CONNECT = "bluetoothConnect"
        const val PERM_BLUETOOTH_ADVERTISE = "bluetoothAdvertise"
        const val PERM_NEARBY_WIFI_DEVICES = "nearbyWifiDevices"
        const val PERM_NOTIFICATIONS = "notifications"
        const val PERM_LOCATION = "location"

        private val VELA_BLE_SERVICE_UUID =
            UUID.fromString("0000fe8a-0000-1000-8000-00805f9b34fb")
        private val VELA_BLE_HANDSHAKE_CHAR_UUID =
            UUID.fromString("0000fe8b-0000-1000-8000-00805f9b34fb")

        private val MODERN_STANDARDS = setOf("802.11ac", "802.11ax", "802.11be", "ethernet")
        private val JSON_NULL = org.json.JSONObject.NULL
    }
}
