package com.deshit.dash.tv

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.animation.doOnEnd
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.PlayerView
import com.bumptech.glide.Glide
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@UnstableApi
class PlayerActivity : AppCompatActivity(), TextToSpeech.OnInitListener {

    private lateinit var playerView: PlayerView
    private lateinit var imageView: ImageView
    private lateinit var infoContainer: LinearLayout
    private lateinit var infoTitle: TextView
    private lateinit var infoSubtitle: TextView
    private lateinit var downloadProgressContainer: LinearLayout
    private lateinit var textDownloadTitle: TextView
    private lateinit var textDownloadPercent: TextView
    private lateinit var downloadProgressBar: ProgressBar
    private lateinit var textDownloadStats: TextView
    private lateinit var liveBadgePill: LinearLayout
    private lateinit var deviceInfoPill: LinearLayout
    private lateinit var textSubcenter: TextView
    private lateinit var textLiveClock: TextView
    private lateinit var textAppVersion: TextView
    private lateinit var infoAppVersion: TextView
    private lateinit var scheduleInfoPill: LinearLayout
    private lateinit var textMeta: TextView
    private lateinit var textTitle: TextView
    private lateinit var loadingSpinner: ProgressBar
    private lateinit var tapOverlay: View

    // Text / TTS views
    private lateinit var textContainer: FrameLayout
    private lateinit var narrativeLoader: LinearLayout
    private lateinit var loaderTitle: TextView
    private lateinit var loaderSubtitle: TextView
    private lateinit var monolithStage: LinearLayout
    private lateinit var ghostPrev: TextView
    private lateinit var activeSentence: TextView
    private lateinit var ghostNext: TextView
    private lateinit var readingProgressFill: View

    private var player: ExoPlayer? = null
    private var livePlayer: ExoPlayer? = null
    private var socketManager: SocketManager? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false

    private var deviceId: String = ""
    private var deviceToken: String = ""
    private var deviceName: String = ""
    private var subcenterName: String = ""
    private var schedule: List<ScheduleItem> = emptyList()
    private var currentIndex = 0
    private var isOverrideActive = false
    private var overrideItem: ScheduleItem? = null
    private var currentMedia: ScheduleItem? = null

    // Live broadcast state (LIVE > TIER_1 > TIER_2 > TIER_3)
    private var isLiveActive = false
    private var activeLiveBroadcast: ApiClient.LiveBroadcastPayload? = null
    private var liveJitterRunnable: Runnable? = null
    private var liveRetryRunnable: Runnable? = null
    private var liveErrorCount = 0
    private var livePollCounter = 0

    // TTS state
    private var ttsSentences: List<String> = emptyList()
    private var ttsSentenceIndex = 0
    private var ttsRenderId = 0
    private var currentTtsLocale: Locale? = null

    private lateinit var updateManager: UpdateManager

    private val handler = Handler(Looper.getMainLooper())
    private var heartbeatRunnable: Runnable? = null
    private var imageRunnable: Runnable? = null
    private var guardRunnable: Runnable? = null
    private var errorRetryRunnable: Runnable? = null
    private var consecutiveErrors = 0
    private val gson = Gson()

    private val clockRunnable = object : Runnable {
        override fun run() {
            try {
                val cal = ApiClient.getCalibratedCalendar()
                val timeFmt = SimpleDateFormat("hh:mm:ss a", Locale.US).apply {
                    timeZone = ApiClient.OPERATIONAL_TIMEZONE
                }
                textLiveClock.text = timeFmt.format(cal.time)

                if (schedule.isEmpty() && infoContainer.visibility == View.VISIBLE) {
                    updateWaitingDiagnostics()
                }
            } catch (_: Exception) {}
            handler.postDelayed(this, 1000L)
        }
    }

    private val TAG = "PlayerActivity"
    private val PREF_CACHED_SCHEDULE = "cached_raw_schedule_json"
    private val IMAGE_DURATION_MS = 10000L
    private val CROSSFADE_DURATION_MS = 1000L
    private val ERROR_RETRY_BACKOFF_MS = 10000L

    private fun getImageDurationMs(item: ScheduleItem): Long {
        val sec = item.durationSec
        return if (sec != null && sec in 3..3600) sec * 1000L else IMAGE_DURATION_MS
    }

    private fun playlistSignature(items: List<ScheduleItem>): List<String> {
        return items.map { "${it.mediaId}:${it.durationSec ?: ""}" }
    }

    // Browser-matched messages
    private val MSG_NO_CONTENT_TITLE = "Waiting for Content"
    private val MSG_NO_CONTENT_SUBTITLE = "Create a schedule in the CMS dashboard to start playback"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CrashHandler(this).register()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_player)

        // Immersive fullscreen — hide system bars
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).let { controller ->
            controller.hide(WindowInsetsCompat.Type.statusBars() or WindowInsetsCompat.Type.navigationBars())
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }

        bindViews()
        loadCredentials()
        setupUiInteractions()

        initPlayer()
        initTts()
        updateManager = UpdateManager(this)
        updateManager.startPeriodicChecks()
        connectSocket()
        startHeartbeat()
        startPlaylistGuard()
        handler.post(clockRunnable)

        loadCachedScheduleFromPrefs()

        lifecycleScope.launch {
            loadSchedule()
            checkActiveLiveFromServer()
        }
    }

    private fun loadCachedScheduleFromPrefs() {
        try {
            val prefs = getSharedPreferences("tv_prefs", MODE_PRIVATE)
            val json = prefs.getString(PREF_CACHED_SCHEDULE, null) ?: return
            if (json.isBlank()) return
            val type = object : TypeToken<List<ScheduleItem>>() {}.type
            val cached: List<ScheduleItem> = gson.fromJson(json, type) ?: return
            if (cached.isNotEmpty()) {
                rawScheduleItems = cached
                val active = filterActiveItems(cached)
                Log.d(TAG, "Restored ${cached.size} cached schedule entries (${active.size} active) from local storage")
                updateActiveSchedule(active)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to restore cached schedule from prefs", e)
        }
    }

    private fun saveCachedScheduleToPrefs(items: List<ScheduleItem>) {
        try {
            getSharedPreferences("tv_prefs", MODE_PRIVATE).edit()
                .putString(PREF_CACHED_SCHEDULE, gson.toJson(items))
                .apply()
        } catch (e: Exception) {
            Log.w(TAG, "Failed to persist schedule cache to prefs", e)
        }
    }

    private fun bindViews() {
        playerView = findViewById(R.id.playerView)
        imageView = findViewById(R.id.imageView)
        infoContainer = findViewById(R.id.infoContainer)
        infoTitle = findViewById(R.id.infoTitle)
        infoSubtitle = findViewById(R.id.infoSubtitle)
        downloadProgressContainer = findViewById(R.id.downloadProgressContainer)
        textDownloadTitle = findViewById(R.id.textDownloadTitle)
        textDownloadPercent = findViewById(R.id.textDownloadPercent)
        downloadProgressBar = findViewById(R.id.downloadProgressBar)
        textDownloadStats = findViewById(R.id.textDownloadStats)
        liveBadgePill = findViewById(R.id.liveBadgePill)
        deviceInfoPill = findViewById(R.id.deviceInfoPill)
        textSubcenter = findViewById(R.id.textSubcenter)
        textLiveClock = findViewById(R.id.textLiveClock)
        textAppVersion = findViewById(R.id.textAppVersion)
        infoAppVersion = findViewById(R.id.infoAppVersion)
        scheduleInfoPill = findViewById(R.id.scheduleInfoPill)
        textMeta = findViewById(R.id.textMeta)
        textTitle = findViewById(R.id.textTitle)
        loadingSpinner = findViewById(R.id.loadingSpinner)
        tapOverlay = findViewById(R.id.tapOverlay)

        textContainer = findViewById(R.id.textContainer)
        narrativeLoader = findViewById(R.id.narrativeLoader)
        loaderTitle = findViewById(R.id.loaderTitle)
        loaderSubtitle = findViewById(R.id.loaderSubtitle)
        monolithStage = findViewById(R.id.monolithStage)
        ghostPrev = findViewById(R.id.ghostPrev)
        activeSentence = findViewById(R.id.activeSentence)
        ghostNext = findViewById(R.id.ghostNext)
        readingProgressFill = findViewById(R.id.readingProgressFill)
    }

    private fun loadCredentials() {
        deviceId = intent.getStringExtra("device_id") ?: return finish()
        deviceToken = intent.getStringExtra("token") ?: return finish()

        val prefs = getSharedPreferences("tv_prefs", MODE_PRIVATE)
        deviceName = prefs.getString("device_name", "TV Player") ?: "TV Player"
        subcenterName = prefs.getString("subcenter_name", "") ?: ""

        val versionName = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: "1.3"
        } catch (_: Exception) { "1.3" }

        textSubcenter.text = subcenterName.ifEmpty { "—" }
        textAppVersion.text = "v$versionName"
        infoAppVersion.text = "MPL-Dash-TV v$versionName"
        deviceInfoPill.visibility = View.VISIBLE
    }

    private val hidePillRunnable = Runnable {
        // Keep subcenter name & live clock permanently visible in top-right corner at all times
        deviceInfoPill.visibility = View.VISIBLE
        if (schedule.isNotEmpty() || (isOverrideActive && overrideItem != null)) {
            deviceInfoPill.animate()
                .alpha(0.88f)
                .setDuration(400L)
                .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator())
                .start()
        }
    }

    private fun showPillTemporarily(durationMs: Long = 5000L) {
        handler.removeCallbacks(hidePillRunnable)
        deviceInfoPill.visibility = View.VISIBLE
        deviceInfoPill.animate().cancel()
        deviceInfoPill.animate().alpha(1f).setDuration(250L).start()
        if (schedule.isNotEmpty() || (isOverrideActive && overrideItem != null)) {
            handler.postDelayed(hidePillRunnable, durationMs)
        }
    }

    private fun setupUiInteractions() {
        tapOverlay.setOnClickListener {
            showPillTemporarily(5000L)
            if (schedule.isNotEmpty() || (isOverrideActive && overrideItem != null)) {
                scheduleInfoPill.alpha = 1f
            }
        }
        deviceInfoPill.setOnLongClickListener {
            showExitOrResetDialog()
            true
        }
    }

    private fun showExitOrResetDialog() {
        val dialog = android.app.Dialog(this)
        dialog.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE)
        dialog.setContentView(R.layout.dialog_exit_player)
        dialog.window?.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT))

        val btnResume = dialog.findViewById<android.widget.Button>(R.id.btnResume)
        val btnCloseApp = dialog.findViewById<android.widget.Button>(R.id.btnCloseApp)
        val btnResetPairing = dialog.findViewById<android.widget.TextView>(R.id.btnResetPairing)

        btnResume?.setOnClickListener {
            dialog.dismiss()
        }

        btnCloseApp?.setOnClickListener {
            dialog.dismiss()
            finishAffinity()
        }

        btnResetPairing?.setOnClickListener {
            dialog.dismiss()
            showConfirmResetDialog()
        }

        dialog.show()
        btnResume?.requestFocus()
    }

    private fun showConfirmResetDialog() {
        android.app.AlertDialog.Builder(this)
            .setTitle("Reset Device Pairing?")
            .setMessage("This display will disconnect from Desh-IT Dash. You will need a new 6-digit code from the Web CMS to reconnect.")
            .setPositiveButton("Confirm Reset") { _, _ ->
                getSharedPreferences("tv_prefs", MODE_PRIVATE).edit().clear().apply()
                val intent = android.content.Intent(this, MainActivity::class.java).apply {
                    flags = android.content.Intent.FLAG_ACTIVITY_NEW_TASK or android.content.Intent.FLAG_ACTIVITY_CLEAR_TASK
                }
                startActivity(intent)
                finish()
            }
            .setNegativeButton("Keep Paired", null)
            .show()
    }

    private fun initPlayer() {
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(15000, 60000, 2500, 5000)
            .build()

        val trackSelector = DefaultTrackSelector(this)

        val renderersFactory = DefaultRenderersFactory(this)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)

        player = ExoPlayer.Builder(this)
            .setLoadControl(loadControl)
            .setTrackSelector(trackSelector)
            .setRenderersFactory(renderersFactory)
            .build()
            .apply {
                playerView.player = this
                playerView.useController = false

                addListener(object : Player.Listener {
                    override fun onPlaybackStateChanged(state: Int) {
                        when (state) {
                            Player.STATE_READY -> loadingSpinner.visibility = View.GONE
                            Player.STATE_BUFFERING -> loadingSpinner.visibility = View.VISIBLE
                            Player.STATE_ENDED -> {
                                if (isLiveActive) {
                                    Log.w(TAG, "Live HLS stream ended unexpectedly; scheduling recovery")
                                    scheduleLiveRecovery()
                                } else {
                                    playNext()
                                }
                            }
                        }
                    }

                    override fun onRenderedFirstFrame() {
                        consecutiveErrors = 0
                        liveErrorCount = 0
                        playerView.animate()
                            .alpha(1f)
                            .setDuration(CROSSFADE_DURATION_MS)
                            .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator())
                            .start()
                        imageView.animate()
                            .alpha(0f)
                            .setDuration(CROSSFADE_DURATION_MS)
                            .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator())
                            .start()
                        hideTextContainer()
                        loadingSpinner.visibility = View.GONE
                    }

                    override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                        Log.e(TAG, "Player error: ${error.message}")
                        loadingSpinner.visibility = View.GONE
                        if (isLiveActive) {
                            scheduleLiveRecovery()
                            return
                        }
                        errorRetryRunnable?.let { handler.removeCallbacks(it) }
                        consecutiveErrors++
                        val delayMs = if (schedule.isNotEmpty() && consecutiveErrors >= schedule.size) {
                            Log.w(TAG, "All ${schedule.size} scheduled items failed (likely offline/uncached); backing off ${ERROR_RETRY_BACKOFF_MS}ms")
                            ERROR_RETRY_BACKOFF_MS
                        } else {
                            400L
                        }
                        errorRetryRunnable = Runnable { playNext() }
                        handler.postDelayed(errorRetryRunnable!!, delayMs)
                    }
                })
            }
    }

    private fun initTts() {
        tts = TextToSpeech(this, this)
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            ttsReady = true
            Log.d(TAG, "TTS initialized successfully")
        } else {
            Log.e(TAG, "TTS initialization failed")
        }
    }

    private var rawScheduleItems: List<ScheduleItem> = emptyList()

    private fun connectSocket() {
        socketManager = SocketManager(
            deviceId = deviceId,
            deviceName = deviceName,
            token = deviceToken,
            onOverride = { mediaId, url, tier ->
                runOnUiThread {
                    val inferredType = inferMediaType(url)
                    overrideItem = ScheduleItem(
                        id = "override", mediaId = mediaId, url = url,
                        filename = null, type = inferredType, tier = tier,
                        contentName = "Override", categoryName = null, contentTypeName = null,
                        startDate = null, endDate = null,
                        startTime = null, endTime = null
                    )
                    isOverrideActive = true
                    currentIndex = 0
                    if (!isLiveActive) {
                        playCurrent()
                    }
                }
            },
            onResume = {
                runOnUiThread {
                    isOverrideActive = false
                    overrideItem = null
                    currentIndex = 0
                    if (!isLiveActive) {
                        playCurrent()
                    }
                }
            },
            onSync = {
                lifecycleScope.launch { loadSchedule() }
            },
            onUpdate = { versionCode, apkUrl, changelog ->
                runOnUiThread {
                    updateManager.checkForUpdate(silent = false, forcedApkUrl = apkUrl, targetVersion = versionCode)
                }
            },
            onMigrate = { newServerUrl ->
                runOnUiThread {
                    ApiClient.setBaseUrl(newServerUrl)
                    getSharedPreferences("tv_prefs", MODE_PRIVATE).edit()
                        .putString("server_url", newServerUrl)
                        .apply()
                    Toast.makeText(this@PlayerActivity, "Server migrated to: $newServerUrl", Toast.LENGTH_LONG).show()
                    lifecycleScope.launch { loadSchedule() }
                }
            },
            onLiveStart = { payload ->
                runOnUiThread {
                    enterLiveMode(payload)
                }
            },
            onLiveStop = { broadcastId ->
                runOnUiThread {
                    exitLiveMode(broadcastId)
                }
            },
            onConnected = {
                lifecycleScope.launch {
                    checkActiveLiveFromServer()
                }
            }
        )
        socketManager?.connect()
    }

    // ── Live Broadcast Control (LIVE > TIER_1 > TIER_2 > TIER_3) ───────────────

    private fun checkActiveLiveFromServer() {
        lifecycleScope.launch {
            val status = ApiClient.fetchActiveLiveStatus(deviceId, deviceToken) ?: return@launch
            runOnUiThread {
                if (status.active && status.live != null && status.live.hlsUrl.isNotBlank()) {
                    enterLiveMode(status.live)
                } else if (!status.active && isLiveActive) {
                    exitLiveMode()
                }
            }
        }
    }

    private fun enterLiveMode(payload: ApiClient.LiveBroadcastPayload) {
        if (isLiveActive && activeLiveBroadcast?.broadcastId == payload.broadcastId) {
            return
        }
        Log.i(TAG, "Entering LIVE mode: ${payload.broadcastId} (${payload.hlsUrl})")

        imageRunnable?.let { handler.removeCallbacks(it) }
        imageRunnable = null
        errorRetryRunnable?.let { handler.removeCallbacks(it) }
        errorRetryRunnable = null
        liveJitterRunnable?.let { handler.removeCallbacks(it) }
        liveRetryRunnable?.let { handler.removeCallbacks(it) }

        isLiveActive = true
        activeLiveBroadcast = payload
        liveErrorCount = 0

        // Stop scheduled playback WITHOUT removing any cached files
        player?.stop()
        player?.clearMediaItems()
        stopTts()
        hideTextContainer()
        hideScheduleInfo()
        hideNoContent()
        imageView.animate().cancel()
        imageView.alpha = 0f

        liveBadgePill.visibility = View.VISIBLE
        deviceInfoPill.visibility = View.VISIBLE
        deviceInfoPill.alpha = 0.88f
        loadingSpinner.visibility = View.VISIBLE

        // Random 0–1500ms connect jitter prevents thundering herd across 100 TVs
        val jitterMs = (0..1500).random().toLong()
        liveJitterRunnable = Runnable {
            if (isLiveActive && activeLiveBroadcast?.broadcastId == payload.broadcastId) {
                startLiveHlsStream(payload.hlsUrl)
            }
        }
        handler.postDelayed(liveJitterRunnable!!, jitterMs)
    }

    private fun ensureLivePlayer(): ExoPlayer {
        livePlayer?.let { return it }

        val liveLoadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(2500, 6000, 1000, 1500)
            .build()

        val trackSelector = DefaultTrackSelector(this)
        val renderersFactory = DefaultRenderersFactory(this)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)

        return ExoPlayer.Builder(this)
            .setLoadControl(liveLoadControl)
            .setTrackSelector(trackSelector)
            .setRenderersFactory(renderersFactory)
            .build()
            .apply {
                addListener(object : Player.Listener {
                    override fun onPlaybackStateChanged(state: Int) {
                        when (state) {
                            Player.STATE_READY -> loadingSpinner.visibility = View.GONE
                            Player.STATE_BUFFERING -> loadingSpinner.visibility = View.VISIBLE
                            Player.STATE_ENDED -> {
                                if (isLiveActive) {
                                    Log.w(TAG, "Live HLS stream ended unexpectedly; scheduling recovery")
                                    scheduleLiveRecovery()
                                }
                            }
                        }
                    }

                    override fun onRenderedFirstFrame() {
                        if (!isLiveActive) return
                        liveErrorCount = 0
                        playerView.animate()
                            .alpha(1f)
                            .setDuration(CROSSFADE_DURATION_MS)
                            .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator())
                            .start()
                        imageView.animate()
                            .alpha(0f)
                            .setDuration(CROSSFADE_DURATION_MS)
                            .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator())
                            .start()
                        hideTextContainer()
                        loadingSpinner.visibility = View.GONE
                    }

                    override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                        Log.e(TAG, "Live player error: ${error.message}")
                        loadingSpinner.visibility = View.GONE
                        if (isLiveActive) {
                            scheduleLiveRecovery()
                        }
                    }
                })
                livePlayer = this
            }
    }

    private fun startLiveHlsStream(hlsUrl: String) {
        Log.d(TAG, "Starting low-latency Media3 HLS stream: $hlsUrl")
        player?.stop()
        player?.clearMediaItems()

        val lp = ensureLivePlayer()
        playerView.player = lp
        playerView.useController = false
        playerView.alpha = 0f
        loadingSpinner.visibility = View.VISIBLE

        val liveConfig = MediaItem.LiveConfiguration.Builder()
            .setTargetOffsetMs(2500L)
            .setMinOffsetMs(1500L)
            .setMaxOffsetMs(5000L)
            .setMinPlaybackSpeed(0.97f)
            .setMaxPlaybackSpeed(1.03f)
            .build()

        val mediaItem = MediaItem.Builder()
            .setUri(Uri.parse(hlsUrl))
            .setMimeType(MimeTypes.APPLICATION_M3U8)
            .setLiveConfiguration(liveConfig)
            .build()

        lp.setMediaItem(mediaItem)
        lp.prepare()
        lp.playWhenReady = true
    }

    private fun scheduleLiveRecovery() {
        liveRetryRunnable?.let { handler.removeCallbacks(it) }
        liveErrorCount++
        val delayMs = 2500L + (0..700).random().toLong()
        liveRetryRunnable = Runnable {
            if (!isLiveActive) return@Runnable
            val currentLive = activeLiveBroadcast ?: return@Runnable
            if (liveErrorCount >= 8) {
                Log.w(TAG, "Live HLS recovery exhausted ($liveErrorCount attempts); resuming schedule")
                exitLiveMode()
                return@Runnable
            }
            lifecycleScope.launch {
                val resp = ApiClient.fetchActiveLiveStatus(deviceId, deviceToken)
                runOnUiThread {
                    if (!isLiveActive) return@runOnUiThread
                    if (resp != null && !resp.active) {
                        exitLiveMode()
                    } else {
                        val url = resp?.live?.hlsUrl ?: currentLive.hlsUrl
                        startLiveHlsStream(url)
                    }
                }
            }
        }
        handler.postDelayed(liveRetryRunnable!!, delayMs)
    }

    private fun exitLiveMode(broadcastId: String? = null) {
        if (!isLiveActive) return
        if (broadcastId != null && activeLiveBroadcast?.broadcastId != null && broadcastId != activeLiveBroadcast?.broadcastId) {
            return
        }
        Log.i(TAG, "Exiting LIVE mode; resuming highest-priority schedule")

        liveJitterRunnable?.let { handler.removeCallbacks(it) }
        liveJitterRunnable = null
        liveRetryRunnable?.let { handler.removeCallbacks(it) }
        liveRetryRunnable = null

        isLiveActive = false
        activeLiveBroadcast = null
        liveErrorCount = 0

        liveBadgePill.visibility = View.GONE
        loadingSpinner.visibility = View.GONE
        livePlayer?.stop()
        livePlayer?.release()
        livePlayer = null
        playerView.player = player
        player?.stop()
        player?.clearMediaItems()

        schedule = filterActiveItems(rawScheduleItems)
        currentIndex = 0
        playCurrent()
    }

    private fun startHeartbeat() {
        heartbeatRunnable = object : Runnable {
            override fun run() {
                lifecycleScope.launch {
                    ApiClient.sendHeartbeat(deviceId, deviceToken)
                }
                handler.postDelayed(this, 60000)
            }
        }
        handler.post(heartbeatRunnable!!)
    }

    private var lastScheduleFetchMs: Long = 0L

    private fun startPlaylistGuard() {
        guardRunnable = object : Runnable {
            override fun run() {
                if (!isLiveActive && !isOverrideActive) {
                    evaluateAndSyncSchedule()
                }
                livePollCounter++
                if (livePollCounter % 15 == 0) {
                    checkActiveLiveFromServer()
                }
                // High precision 1-second boundary check to stop/transition immediately when schedule hits
                handler.postDelayed(this, 1000L)
            }
        }
        handler.post(guardRunnable!!)
    }

    private fun evaluateAndSyncSchedule() {
        val nowMs = System.currentTimeMillis()
        // If playlist is empty, re-query server every 10 seconds to catch newly scheduled CMS items
        if (rawScheduleItems.isEmpty() || (schedule.isEmpty() && nowMs - lastScheduleFetchMs > 10000L)) {
            lastScheduleFetchMs = nowMs
            lifecycleScope.launch { loadSchedule() }
            return
        }
        val active = filterActiveItems(rawScheduleItems)
        updateActiveSchedule(active)
    }

    private suspend fun loadSchedule() {
        try {
            lastScheduleFetchMs = System.currentTimeMillis()
            val items = ApiClient.fetchSchedule(deviceId, deviceToken)
            rawScheduleItems = items
            saveCachedScheduleToPrefs(items)
            val active = filterActiveItems(items)
            updateActiveSchedule(active)

            // Evict ONLY media no longer referenced by ANY assigned schedule (preserve upcoming & recurring offline caches)
            val allScheduledMediaIds = items.map { it.mediaId }.toSet()
            MediaCacheManager.pruneUnused(this@PlayerActivity, allScheduledMediaIds)

            // Pre-cache active items FIRST, then upcoming scheduled items so offline playback is ready ahead of time
            preloadMedia(active, items)
        } catch (e: Exception) {
            Log.e(TAG, "Schedule load failed — keeping existing cached schedule", e)
        }
    }

    private fun preloadMedia(activeItems: List<ScheduleItem>, allItems: List<ScheduleItem>) {
        lifecycleScope.launch(Dispatchers.IO) {
            val ordered = (activeItems + allItems).distinctBy { it.mediaId }
            for (item in ordered) {
                if (item.url.isNullOrBlank()) continue
                val type = getMediaType(item)
                if (type == "video" || type == "image") {
                    if (!MediaCacheManager.isCached(this@PlayerActivity, item)) {
                        Log.d(TAG, "Pre-caching media in background: ${item.contentName ?: item.filename}")
                        MediaCacheManager.downloadMedia(this@PlayerActivity, item)
                    }
                }
            }
        }
    }

    private fun updateActiveSchedule(active: List<ScheduleItem>) {
        val wasEmpty = schedule.isEmpty()
        val isNowEmpty = active.isEmpty()

        if (isNowEmpty && !wasEmpty) {
            // Schedule strictly ended — stop playback cleanly, but keep cached files on disk for next recurring window
            runOnUiThread {
                schedule = emptyList()
                showNoContent(MSG_NO_CONTENT_TITLE, MSG_NO_CONTENT_SUBTITLE)
                updateWaitingDiagnostics()
            }
            return
        }

        if (isNowEmpty && wasEmpty) {
            // Still empty — update waiting diagnostics without flashing or restarting animations
            runOnUiThread {
                if (infoContainer.visibility != View.VISIBLE) {
                    showNoContent(MSG_NO_CONTENT_TITLE, MSG_NO_CONTENT_SUBTITLE)
                }
                updateWaitingDiagnostics()
            }
            return
        }

        // Active schedule is NOT empty:
        val playlistChanged = playlistSignature(active) != playlistSignature(schedule)
        val currentMediaExpired = currentMedia != null && active.none { it.mediaId == currentMedia?.mediaId }

        if (active.isNotEmpty() && (playlistChanged || currentMediaExpired || currentMedia == null)) {
            Log.d(TAG, "Active schedule updated: ${active.size} items (playlistChanged=$playlistChanged, expired=$currentMediaExpired)")
            val shouldSeamlessKeepCurrent = playlistChanged && !currentMediaExpired && currentMedia != null && !wasEmpty
            schedule = active
            if (!isOverrideActive && !isLiveActive) {
                runOnUiThread {
                    if (shouldSeamlessKeepCurrent) {
                        val idx = active.indexOfFirst { it.mediaId == currentMedia?.mediaId }
                        currentIndex = if (idx >= 0) idx else 0
                        Log.d(TAG, "Seamless playlist update: keeping current media playing at index $currentIndex")
                    } else {
                        currentIndex = 0
                        playCurrent()
                    }
                }
            }
        }
    }

    private fun formatTime12h(timeStr: String?): String {
        if (timeStr.isNullOrBlank()) return "—"
        return try {
            val parts = timeStr.trim().split(":")
            val h = parts[0].toInt()
            val m = if (parts.size > 1) parts[1].toInt() else 0
            val ampm = if (h >= 12) "PM" else "AM"
            val h12 = when (val mod = h % 12) {
                0 -> 12
                else -> mod
            }
            String.format(Locale.US, "%02d:%02d %s", h12, m, ampm)
        } catch (_: Exception) {
            timeStr
        }
    }

    private fun findUpcomingSchedule(): Pair<ScheduleItem, String>? {
        val cal = ApiClient.getCalibratedCalendar()
        val secondsNow = cal.get(java.util.Calendar.HOUR_OF_DAY) * 3600 +
                         cal.get(java.util.Calendar.MINUTE) * 60 +
                         cal.get(java.util.Calendar.SECOND)

        val fmtDate = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            timeZone = ApiClient.OPERATIONAL_TIMEZONE
        }
        val todayStr = fmtDate.format(cal.time)

        // 1. Check for schedules scheduled for TODAY whose startTime is in the future
        val todayUpcoming = rawScheduleItems.filter { item ->
            val startStr = item.startDate?.take(10)
            val endStr = item.endDate?.take(10)
            val dateOk = item.isRecurring || (
                (startStr == null || startStr <= todayStr) &&
                (endStr == null || endStr >= todayStr)
            )
            if (!dateOk) return@filter false

            val startSec = parseTimeToSeconds(item.startTime, defaultSecond = 0)
            startSec != null && startSec > secondsNow
        }.minByOrNull { parseTimeToSeconds(it.startTime) ?: Int.MAX_VALUE }

        if (todayUpcoming != null) {
            val window = "${formatTime12h(todayUpcoming.startTime)} to ${formatTime12h(todayUpcoming.endTime)}"
            return Pair(todayUpcoming, "Upcoming Today ($window)")
        }

        // 2. Check for schedules on FUTURE DATES
        val futureUpcoming = rawScheduleItems.filter { item ->
            val startStr = item.startDate?.take(10)
            !item.isRecurring && startStr != null && startStr > todayStr
        }.minByOrNull { it.startDate ?: "" }

        if (futureUpcoming != null) {
            val startStr = futureUpcoming.startDate?.take(10) ?: ""
            val window = "${formatTime12h(futureUpcoming.startTime)} to ${formatTime12h(futureUpcoming.endTime)}"
            val formattedDate = try {
                val parsed = SimpleDateFormat("yyyy-MM-dd", Locale.US).parse(startStr)
                if (parsed != null) SimpleDateFormat("MMM dd, yyyy", Locale.US).format(parsed) else startStr
            } catch (_: Exception) { startStr }
            return Pair(futureUpcoming, "Upcoming on $formattedDate ($window)")
        }

        return null
    }

    private fun updateWaitingDiagnostics() {
        if (schedule.isNotEmpty() || downloadProgressContainer.visibility == View.VISIBLE) return
        try {
            val cal = ApiClient.getCalibratedCalendar()
            val timeFmt = SimpleDateFormat("hh:mm:ss a", Locale.US).apply {
                timeZone = ApiClient.OPERATIONAL_TIMEZONE
            }
            val currentTimeStr = timeFmt.format(cal.time)

            val upcoming = findUpcomingSchedule()
            val newTitle: String
            val newSubtitle: String
            if (upcoming != null) {
                val (item, timeline) = upcoming
                val name = item.contentName ?: item.filename ?: "Content"
                newTitle = "Upcoming Schedule"
                newSubtitle = "Current Time: $currentTimeStr (BST)\n$timeline:\n$name"
            } else {
                newTitle = MSG_NO_CONTENT_TITLE
                newSubtitle = "Current Time: $currentTimeStr (BST)\nNo upcoming schedules configured for today"
            }
            if (infoTitle.text.toString() != newTitle) infoTitle.text = newTitle
            if (infoSubtitle.text.toString() != newSubtitle) infoSubtitle.text = newSubtitle
        } catch (_: Exception) {}
    }

    private fun parseTimeToSeconds(timeStr: String?, defaultSecond: Int = 0): Int? {
        if (timeStr.isNullOrBlank()) return null
        val parts = timeStr.trim().split(":")
        val h = parts.getOrNull(0)?.toIntOrNull() ?: return null
        val m = parts.getOrNull(1)?.toIntOrNull() ?: 0
        val s = parts.getOrNull(2)?.toIntOrNull() ?: defaultSecond
        return h * 3600 + m * 60 + s
    }

    private fun tierRank(tier: String?): Int {
        return when (tier?.trim()?.uppercase()) {
            "TIER_1", "OVERRIDE", "1" -> 1
            "TIER_2", "2" -> 2
            else -> 3
        }
    }

    private fun filterActiveItems(items: List<ScheduleItem>): List<ScheduleItem> {
        val cal = ApiClient.getCalibratedCalendar()
        val secondsNow = cal.get(java.util.Calendar.HOUR_OF_DAY) * 3600 +
                         cal.get(java.util.Calendar.MINUTE) * 60 +
                         cal.get(java.util.Calendar.SECOND)

        val fmtDate = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            timeZone = ApiClient.OPERATIONAL_TIMEZONE
        }
        val todayStr = fmtDate.format(cal.time)

        val eligible = items.filter { item ->
            val type = (item.type ?: "image").lowercase()
            // Accept video, image, text, pdf, docx
            if (type != "video" && type != "image" && type != "text" &&
                type != "pdf" && type != "docx" && type != "document") {
                val ext = item.url?.substringAfterLast('.', "")?.lowercase() ?: ""
                if (ext !in listOf("mp4", "webm", "ogg", "mov", "mkv", "jpg", "jpeg", "png", "gif", "webp", "pdf", "txt", "md", "docx")) {
                    return@filter false
                }
            }

            // Robust string comparison on "yyyy-MM-dd"
            val dateOk = if (item.isRecurring) {
                true
            } else {
                try {
                    val startStr = item.startDate?.let {
                        if (it.length >= 10) it.substring(0, 10) else it
                    }
                    val endStr = item.endDate?.let {
                        if (it.length >= 10) it.substring(0, 10) else it
                    }
                    (startStr == null || startStr <= todayStr) &&
                    (endStr == null || endStr >= todayStr)
                } catch (_: Exception) { true }
            }

            val timeOk = try {
                val startSec = parseTimeToSeconds(item.startTime, defaultSecond = 0)
                // If endTime is e.g. "13:20", it means inclusive of that entire minute (13:20:59)
                val endSec = parseTimeToSeconds(item.endTime, defaultSecond = 59)

                (startSec == null || startSec <= secondsNow) &&
                (endSec == null || endSec >= secondsNow)
            } catch (_: Exception) { true }

            dateOk && timeOk && !item.url.isNullOrEmpty()
        }

        if (eligible.isEmpty()) return emptyList()
        val highestTier = eligible.minOf { tierRank(it.tier) }
        return eligible.filter { tierRank(it.tier) == highestTier }
    }

    private fun inferMediaType(url: String?): String {
        if (url == null) return "image"
        val ext = url.substringAfterLast('.', "").lowercase().substringBefore("?")
        return when (ext) {
            "mp4", "webm", "ogg", "mov", "mkv" -> "video"
            "pdf" -> "pdf"
            "txt", "md", "json" -> "text"
            "docx", "doc", "pptx", "ppt" -> "docx"
            else -> "image"
        }
    }

    private fun getMediaType(item: ScheduleItem): String {
        val type = (item.type ?: "").lowercase()
        return when {
            type == "video" -> "video"
            type == "image" -> "image"
            type == "text" -> "text"
            type == "pdf" -> "pdf"
            type == "docx" -> "docx"
            type == "document" -> inferMediaType(item.url)
            else -> inferMediaType(item.url)
        }
    }

    private fun playCurrent() {
        if (isLiveActive) return
        val playlist = if (isOverrideActive && overrideItem != null) {
            listOf(overrideItem!!)
        } else schedule

        if (playlist.isEmpty()) {
            showNoContent(MSG_NO_CONTENT_TITLE, MSG_NO_CONTENT_SUBTITLE)
            return
        }

        if (currentIndex >= playlist.size) currentIndex = 0
        val item = playlist[currentIndex]
        val url = item.url ?: return playNext()

        currentMedia = item
        val mediaType = getMediaType(item)
        showPillTemporarily(5000L)

        // For video & image: verify local zero-buffering cache
        if (mediaType == "video" || mediaType == "image") {
            if (MediaCacheManager.isCached(this, item)) {
                // INSTANT ZERO-BUFFERING LOCAL PLAYBACK
                val cachedFile = MediaCacheManager.getCachedFile(this, item)
                hideDownloadProgress()
                hideNoContent()
                startCachedPlayback(item, cachedFile, mediaType)
                return
            }

            // Not yet in cache: Start streaming immediately with FastStart while caching in background!
            Log.d(TAG, "Media not yet in cache: ${item.contentName ?: item.filename}. Starting immediate streaming playback while caching in background.")

            // Start background caching job so future playback loops are 100% offline & zero-buffering
            lifecycleScope.launch {
                MediaCacheManager.downloadMedia(this@PlayerActivity, item)
            }

            // Immediately start streaming playback with zero wait time!
            hideDownloadProgress()
            hideNoContent()
            startStreamingPlayback(item, url, mediaType)
            return
        }

        // Text / document playback
        hideDownloadProgress()
        hideNoContent()
        showScheduleInfo(item)
        reportPlayback(item.mediaId, "started", item.tier)
        playTextMedia(item)
    }

    private fun startCachedPlayback(item: ScheduleItem, file: File, mediaType: String) {
        showScheduleInfo(item)
        reportPlayback(item.mediaId, "started", item.tier)

        if (mediaType == "video") {
            imageRunnable?.let { handler.removeCallbacks(it) }
            val fileUri = Uri.fromFile(file)
            Log.d(TAG, "Playing cached zero-buffering video: $fileUri")
            playerView.alpha = 0f
            player?.setMediaItem(MediaItem.fromUri(fileUri))
            player?.prepare()
            player?.playWhenReady = true
        } else {
            // Image
            hideTextContainer()
            loadingSpinner.visibility = View.GONE
            playerView.animate().alpha(0f).setDuration(CROSSFADE_DURATION_MS)
                .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator()).start()
            player?.pause()

            Glide.with(this)
                .load(file)
                .fitCenter()
                .into(imageView)

            imageView.animate().alpha(1f).setDuration(CROSSFADE_DURATION_MS)
                .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator()).start()

            imageRunnable?.let { handler.removeCallbacks(it) }
            imageRunnable = Runnable { playNext() }
            consecutiveErrors = 0
            handler.postDelayed(imageRunnable!!, getImageDurationMs(item))
        }
    }

    private fun startStreamingPlayback(item: ScheduleItem, url: String, mediaType: String) {
        showScheduleInfo(item)
        reportPlayback(item.mediaId, "started", item.tier)

        if (mediaType == "video") {
            playVideo(url)
        } else {
            playImage(url, getImageDurationMs(item))
        }
    }

    private fun showDownloadProgress(item: ScheduleItem) {
        val name = item.contentName ?: item.filename ?: "Content"
        textDownloadTitle.text = "Caching $name..."
        textDownloadPercent.text = "0%"
        downloadProgressBar.progress = 0
        textDownloadStats.text = "Connecting..."
        downloadProgressContainer.visibility = View.VISIBLE

        infoTitle.text = "Caching Media"
        infoSubtitle.text = "Downloading high-definition content for zero-buffering playback..."
        infoContainer.visibility = View.VISIBLE
        infoContainer.alpha = 1f
    }

    private fun updateDownloadProgress(bytesRead: Long, totalBytes: Long, pct: Int) {
        val safePct = pct.coerceIn(0, 100)
        downloadProgressBar.progress = safePct
        textDownloadPercent.text = "$safePct%"
        if (totalBytes > 0L) {
            textDownloadStats.text = "${formatMb(bytesRead)} / ${formatMb(totalBytes)}"
        } else {
            textDownloadStats.text = "${formatMb(bytesRead)} downloaded"
        }
    }

    private fun hideDownloadProgress() {
        downloadProgressContainer.visibility = View.GONE
    }

    private fun formatMb(bytes: Long): String {
        if (bytes <= 0L) return "0 MB"
        val mb = bytes.toDouble() / (1024.0 * 1024.0)
        return String.format(Locale.US, "%.1f MB", mb)
    }

    private fun playVideo(url: String) {
        imageRunnable?.let { handler.removeCallbacks(it) }
        playerView.alpha = 0f
        loadingSpinner.visibility = View.VISIBLE

        player?.setMediaItem(MediaItem.fromUri(Uri.parse(url)))
        player?.prepare()
        player?.playWhenReady = true
    }

    private fun playImage(url: String, durationMs: Long = IMAGE_DURATION_MS) {
        hideTextContainer()
        loadingSpinner.visibility = View.VISIBLE
        playerView.animate().alpha(0f).setDuration(CROSSFADE_DURATION_MS)
            .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator()).start()
        player?.pause()

        Glide.with(this)
            .load(url)
            .fitCenter()
            .into(imageView)

        handler.postDelayed({ loadingSpinner.visibility = View.GONE }, 500)
        imageView.animate().alpha(1f).setDuration(CROSSFADE_DURATION_MS)
            .setInterpolator(android.view.animation.AccelerateDecelerateInterpolator()).start()

        imageRunnable?.let { handler.removeCallbacks(it) }
        imageRunnable = Runnable { playNext() }
        consecutiveErrors = 0
        handler.postDelayed(imageRunnable!!, durationMs)
    }

    private fun playNext() {
        if (isOverrideActive && overrideItem != null) {
            playCurrent()
            return
        }
        currentIndex++
        if (currentIndex >= schedule.size) currentIndex = 0
        playCurrent()
    }

    // ── Text / Narrative Playback ──────────────────────────────────────────────

    private fun playTextMedia(item: ScheduleItem) {
        val mediaType = getMediaType(item)

        // Show text container with loading state
        textContainer.visibility = View.VISIBLE
        textContainer.alpha = 0f
        textContainer.animate().alpha(1f).setDuration(CROSSFADE_DURATION_MS).start()
        narrativeLoader.visibility = View.VISIBLE
        monolithStage.visibility = View.GONE
        readingProgressFill.visibility = View.GONE

        // Set loader messages matching browser
        when (mediaType) {
            "pdf" -> {
                loaderTitle.text = "Narrating via AI"
                loaderSubtitle.text = "Transforming document content into a professional storytelling experience..."
            }
            "text" -> {
                loaderTitle.text = "Opening the book"
                loaderSubtitle.text = "AI is crafting a professional narration for this content..."
            }
            "docx" -> {
                loaderTitle.text = "Curating narrative"
                loaderSubtitle.text = "Polishing the text and preparing a professional audiobook script..."
            }
        }

        // Fade out video/image
        playerView.animate().alpha(0f).setDuration(CROSSFADE_DURATION_MS).start()
        imageView.animate().alpha(0f).setDuration(CROSSFADE_DURATION_MS).start()
        player?.pause()

        lifecycleScope.launch {
            val text = ApiClient.fetchNarrative(item.mediaId, deviceToken)
            if (text.isNullOrBlank()) {
                Log.w(TAG, "Narrative empty for ${item.mediaId}")
                reportPlayback(item.mediaId, "ended", item.tier)
                playNext()
                return@launch
            }

            // Only proceed if this is still the current media
            if (currentMedia?.mediaId != item.mediaId) return@launch

            runOnUiThread {
                narrativeLoader.visibility = View.GONE
                monolithStage.visibility = View.VISIBLE
                readingProgressFill.visibility = View.VISIBLE
                startTtsPlayback(text, item)
            }
        }
    }

    private fun startTtsPlayback(text: String, item: ScheduleItem) {
        ttsRenderId++
        val currentRenderId = ttsRenderId

        // Sanitize text
        val sanitized = text
            .replace(Regex("\\.\\.+"), ".")
            .replace(Regex("-+"), "-")
            .replace(Regex("\\s\\s+"), " ")
            .trim()

        if (sanitized.isEmpty()) {
            reportPlayback(item.mediaId, "ended", item.tier)
            playNext()
            return
        }

        // Parse sentences — match browser logic
        val sentenceRegex = Regex("[^.!?।]+[.!?।]*")
        ttsSentences = sentenceRegex.findAll(sanitized).map { it.value.trim() }.filter { it.isNotEmpty() }.toList()
        if (ttsSentences.isEmpty()) {
            ttsSentences = listOf(sanitized)
        }
        ttsSentenceIndex = 0

        // Set TTS locale based on language
        val isBengali = containsBengali(sanitized)
        currentTtsLocale = if (isBengali) {
            Locale("bn", "BD")
        } else {
            Locale.US
        }

        tts?.let { engine ->
            val result = engine.setLanguage(currentTtsLocale)
            if (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) {
                // Fallback to default
                engine.language = Locale.getDefault()
            }
        }

        // Set utterance listener for progress tracking
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) {
                runOnUiThread {
                    if (ttsRenderId != currentRenderId || currentMedia?.mediaId != item.mediaId) return@runOnUiThread
                    ttsSentenceIndex++
                    if (ttsSentenceIndex >= ttsSentences.size) {
                        reportPlayback(item.mediaId, "ended", item.tier)
                        playNext()
                    } else {
                        speakCurrentSentence(currentRenderId, item)
                    }
                }
            }
            override fun onError(utteranceId: String?) {
                runOnUiThread {
                    if (ttsRenderId != currentRenderId || currentMedia?.mediaId != item.mediaId) return@runOnUiThread
                    ttsSentenceIndex++
                    if (ttsSentenceIndex >= ttsSentences.size) {
                        reportPlayback(item.mediaId, "ended", item.tier)
                        playNext()
                    } else {
                        speakCurrentSentence(currentRenderId, item)
                    }
                }
            }
        })

        speakCurrentSentence(currentRenderId, item)
    }

    private fun speakCurrentSentence(renderId: Int, item: ScheduleItem) {
        if (ttsRenderId != renderId || currentMedia?.mediaId != item.mediaId) return
        if (ttsSentenceIndex >= ttsSentences.size) {
            reportPlayback(item.mediaId, "ended", item.tier)
            playNext()
            return
        }

        updateMonolithUi()

        val sentence = ttsSentences[ttsSentenceIndex]
        val utteranceId = "tts_${renderId}_${ttsSentenceIndex}"

        tts?.speak(sentence, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
    }

    private fun updateMonolithUi() {
        val prev = if (ttsSentenceIndex > 0) ttsSentences[ttsSentenceIndex - 1] else ""
        val curr = ttsSentences.getOrNull(ttsSentenceIndex) ?: ""
        val next = if (ttsSentenceIndex < ttsSentences.size - 1) ttsSentences[ttsSentenceIndex + 1] else ""

        ghostPrev.text = prev
        activeSentence.text = curr
        ghostNext.text = next

        // Update progress
        val pct = if (ttsSentences.isNotEmpty()) (ttsSentenceIndex.toFloat() / ttsSentences.size) else 0f
        val parentWidth = (readingProgressFill.parent as? View)?.width ?: 180
        readingProgressFill.layoutParams.width = (parentWidth * pct).toInt()
        readingProgressFill.requestLayout()
    }

    private fun containsBengali(text: String): Boolean {
        val bengaliRegex = Regex("[\\u0980-\\u09FF]")
        return bengaliRegex.containsMatchIn(text.substring(0, text.length.coerceAtMost(100)))
    }

    private fun hideTextContainer() {
        if (textContainer.visibility == View.VISIBLE) {
            textContainer.animate()
                .alpha(0f)
                .setDuration(CROSSFADE_DURATION_MS)
                .withEndAction {
                    textContainer.visibility = View.GONE
                }
                .start()
        }
        stopTts()
    }

    private fun stopTts() {
        ttsRenderId++
        tts?.stop()
        ttsSentences = emptyList()
        ttsSentenceIndex = 0
    }

    // ── Playback Control ───────────────────────────────────────────────────────

    /** Hard stop all playback — called when schedule strictly ends */
    private fun stopAllPlayback() {
        Log.d(TAG, "stopAllPlayback: halting all media")
        player?.stop()
        player?.clearMediaItems()
        imageRunnable?.let { handler.removeCallbacks(it) }
        imageRunnable = null
        errorRetryRunnable?.let { handler.removeCallbacks(it) }
        errorRetryRunnable = null
        playerView.animate().alpha(0f).setDuration(CROSSFADE_DURATION_MS).start()
        imageView.animate().alpha(0f).setDuration(CROSSFADE_DURATION_MS).start()
        hideTextContainer()
        hideScheduleInfo()
        hideDownloadProgress()
        currentMedia = null
    }

    private fun showNoContent(title: String, subtitle: String) {
        val hasActiveMedia = currentMedia != null || player?.isPlaying == true || imageRunnable != null
        if (hasActiveMedia) {
            stopAllPlayback()
        }
        handler.removeCallbacks(hidePillRunnable)
        if (deviceInfoPill.alpha < 0.88f || deviceInfoPill.visibility != View.VISIBLE) {
            deviceInfoPill.visibility = View.VISIBLE
            deviceInfoPill.animate().cancel()
            deviceInfoPill.animate().alpha(1f).setDuration(250L).start()
        }
        if (infoTitle.text.toString() != title) infoTitle.text = title
        if (infoSubtitle.text.toString() != subtitle) infoSubtitle.text = subtitle
        // Cancel any pending hide animation and clear any stale AnimatorListener so the card never flashes
        infoContainer.animate().cancel()
        infoContainer.animate().setListener(null)
        infoContainer.alpha = 1f
        infoContainer.visibility = View.VISIBLE
    }

    private fun hideNoContent() {
        hideDownloadProgress()
        infoContainer.animate().cancel()
        infoContainer.animate().setListener(null)
        if (infoContainer.visibility == View.VISIBLE) {
            infoContainer.animate()
                .alpha(0f)
                .setDuration(400)
                .withEndAction {
                    infoContainer.visibility = View.GONE
                    infoContainer.alpha = 1f
                }.start()
        }
    }

    /** Shows schedule info pill matching browser #schedule-info design - permanently visible while playing */
    private fun showScheduleInfo(item: ScheduleItem) {
        val hierarchy = listOfNotNull(item.categoryName, item.contentTypeName)
            .filter { it.isNotBlank() }
            .joinToString(" → ")
        val title = item.contentName ?: item.filename ?: "Now Playing"

        textMeta.text = hierarchy.ifEmpty { "MPL-Dash-TV System" }
        textTitle.text = title

        scheduleInfoPill.visibility = View.VISIBLE
        scheduleInfoPill.alpha = 1f
    }

    private fun hideScheduleInfo() {
        scheduleInfoPill.visibility = View.GONE
        scheduleInfoPill.alpha = 0f
    }

    private fun reportPlayback(mediaId: String, event: String, tier: String? = currentMedia?.tier) {
        lifecycleScope.launch {
            try {
                ApiClient.reportPlayback(deviceId, deviceToken, mediaId, event, event == "ended", tier)
            } catch (_: Exception) {}
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        showExitOrResetDialog()
    }

    override fun onPause() {
        super.onPause()
        player?.playWhenReady = false
        livePlayer?.playWhenReady = false
        tts?.stop()
    }

    override fun onResume() {
        super.onResume()
        WindowInsetsControllerCompat(window, window.decorView).let { controller ->
            controller.hide(WindowInsetsCompat.Type.statusBars() or WindowInsetsCompat.Type.navigationBars())
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        if (isLiveActive) {
            livePlayer?.playWhenReady = true
        } else {
            player?.playWhenReady = true
        }
        // Resume TTS if we were in the middle of a text
        if (currentMedia != null && getMediaType(currentMedia!!) in listOf("text", "pdf", "docx")) {
            // TTS will resume from next sentence on its own loop
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        heartbeatRunnable?.let { handler.removeCallbacks(it) }
        imageRunnable?.let { handler.removeCallbacks(it) }
        guardRunnable?.let { handler.removeCallbacks(it) }
        errorRetryRunnable?.let { handler.removeCallbacks(it) }
        liveJitterRunnable?.let { handler.removeCallbacks(it) }
        liveRetryRunnable?.let { handler.removeCallbacks(it) }
        handler.removeCallbacks(hidePillRunnable)
        handler.removeCallbacks(clockRunnable)
        updateManager.stopPeriodicChecks()
        socketManager?.disconnect()
        livePlayer?.release()
        livePlayer = null
        player?.release()
        player = null
        tts?.stop()
        tts?.shutdown()
        tts = null
    }
}
