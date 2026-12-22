package com.deshit.dash.tv

import android.util.Log
import io.socket.client.IO
import io.socket.client.Socket
import org.json.JSONObject

class SocketManager(
    private val deviceId: String,
    private val deviceName: String?,
    private val token: String,
    private val onOverride: (mediaId: String, url: String, tier: String) -> Unit,
    private val onResume: () -> Unit,
    private val onSync: () -> Unit,
    private val onUpdate: ((versionCode: Int, apkUrl: String, changelog: String?) -> Unit)? = null,
    private val onMigrate: ((newServerUrl: String) -> Unit)? = null,
    private val onLiveStart: ((ApiClient.LiveBroadcastPayload) -> Unit)? = null,
    private val onLiveStop: ((broadcastId: String?) -> Unit)? = null,
    private val onConnected: (() -> Unit)? = null
) {
    private var socket: Socket? = null
    private val TAG = "SocketManager"

    fun connect() {
        try {
            val baseUrl = ApiClient.getServerRootUrl()
            socket = IO.socket(baseUrl, IO.Options().apply {
                reconnection = true
                reconnectionDelay = 1000
                reconnectionDelayMax = 10000
                transports = arrayOf("websocket", "polling")
            })

            socket?.on(Socket.EVENT_CONNECT) {
                Log.d(TAG, "Socket connected")
                socket?.emit("register", JSONObject().apply {
                    put("deviceId", deviceId)
                    put("deviceName", deviceName ?: "TV")
                    put("token", token)
                })
                onConnected?.invoke()
            }

            socket?.on("PLAY_OVERRIDE") { args ->
                if (args.isNotEmpty()) {
                    val data = args[0] as? JSONObject
                    val mediaId = data?.optString("mediaId") ?: return@on
                    val url = data.optString("url") ?: return@on
                    val tier = data.optString("tier") ?: "TIER_1"
                    Log.d(TAG, "PLAY_OVERRIDE: $mediaId")
                    onOverride(mediaId, url, tier)
                }
            }

            socket?.on("RESUME_SCHEDULE") {
                Log.d(TAG, "RESUME_SCHEDULE")
                onResume()
            }

            socket?.on("SYNC_CONTENT") {
                Log.d(TAG, "SYNC_CONTENT")
                onSync()
            }

            socket?.on("APP_UPDATE") { args ->
                if (args.isNotEmpty()) {
                    val data = args[0] as? JSONObject
                    val versionCode = data?.optInt("versionCode", 0) ?: 0
                    val apkUrl = data?.optString("apkUrl") ?: ""
                    val changelog = data?.optString("changelog")
                    if (apkUrl.isNotEmpty()) {
                        Log.d(TAG, "APP_UPDATE received: v$versionCode at $apkUrl")
                        onUpdate?.invoke(versionCode, apkUrl, changelog)
                    }
                }
            }

            socket?.on("SERVER_MIGRATE") { args ->
                if (args.isNotEmpty()) {
                    val data = args[0] as? JSONObject
                    val newUrl = data?.optString("newUrl") ?: ""
                    if (newUrl.isNotEmpty()) {
                        Log.d(TAG, "SERVER_MIGRATE received: $newUrl")
                        onMigrate?.invoke(newUrl)
                    }
                }
            }

            socket?.on("LIVE_START") { args ->
                if (args.isNotEmpty()) {
                    val data = args[0] as? JSONObject ?: return@on
                    val hlsUrl = data.optString("hlsUrl")
                    if (hlsUrl.isNotBlank()) {
                        val payload = ApiClient.LiveBroadcastPayload(
                            broadcastId = data.optString("broadcastId"),
                            title = data.optString("title").takeIf { it.isNotBlank() },
                            speakerName = data.optString("speakerName").takeIf { it.isNotBlank() },
                            speakerDesignation = data.optString("speakerDesignation").takeIf { it.isNotBlank() },
                            speakerNotes = data.optString("speakerNotes").takeIf { it.isNotBlank() },
                            streamKey = data.optString("streamKey").takeIf { it.isNotBlank() },
                            hlsUrl = hlsUrl,
                            profile = data.optString("profile").takeIf { it.isNotBlank() },
                            startedAt = data.optString("startedAt").takeIf { it.isNotBlank() },
                            broadcasterName = data.optString("broadcasterName").takeIf { it.isNotBlank() }
                        )
                        Log.d(TAG, "LIVE_START received: ${payload.broadcastId} -> ${payload.hlsUrl}")
                        onLiveStart?.invoke(payload)
                    }
                }
            }

            socket?.on("LIVE_STOP") { args ->
                val data = args.firstOrNull() as? JSONObject
                val broadcastId = data?.optString("broadcastId")?.takeIf { it.isNotBlank() }
                Log.d(TAG, "LIVE_STOP received: $broadcastId")
                onLiveStop?.invoke(broadcastId)
            }

            socket?.on(Socket.EVENT_DISCONNECT) {
                Log.d(TAG, "Socket disconnected")
            }

            socket?.on(Socket.EVENT_CONNECT_ERROR) {
                Log.w(TAG, "Socket connect error")
            }

            socket?.connect()
        } catch (e: Exception) {
            Log.e(TAG, "Socket init error", e)
        }
    }

    fun disconnect() {
        socket?.disconnect()
        socket?.off()
        socket = null
    }
}
