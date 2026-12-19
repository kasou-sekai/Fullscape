import {
    compareLyricsPreference,
    lyricsPreferenceScore,
} from "../../../services/lyrics-preference";
import { traceLyricsBridge } from "../../../services/lyrics-bridge-trace";
import { LyricsCoordinator } from "../../../services/lyrics-coordinator";
import { groupRichLines, richRuby } from "../../../services/lyrics-rich-document";
import {
    animateFeedback,
    frameSmoothing,
    MOTION,
    prefersReducedMotion,
} from "../../../utils/motion";
import { DOM } from "../../elements";
import CFM from "../../../utils/config";
import {
    enhanceWithThirdPartyLyrics,
    getThirdPartyLyricsDebug,
    publishThirdPartyLyricsDebug,
} from "../../../services/third-party-lyrics";
import type {
    EnhancedLyricLine,
    ThirdPartyLyricsDebug,
    TrackInfo,
} from "../../../services/third-party-lyrics";
import {
    consumeSharedManualReset,
    deleteCachedLyrics,
    getCachedLyricsDebug,
    getCachedLyricsFullEntry,
    getEffectiveCacheSource,
    setCachedLyrics,
} from "../../../services/lyrics-cache";
import {
    getSharedCachedLyrics,
    setSharedBridgeLease,
    syncCachedLyricsToShared,
} from "../../../services/lyrics-bridge";
import type { LyricsCacheEntry, LyricsCacheKind } from "../../../services/lyrics-cache";
import { parseFuriganaMarkup } from "../../../utils/furigana";
import { fetchDictionaryFurigana } from "../../../services/dictionary-furigana";
import { preloadOfflineFuriganaDictionary } from "../../../services/offline-furigana-dictionary";
import { getAudioAnalysis } from "../../../services/audio-analysis";
import type { FuriganaAnnotation, FuriganaRenderData } from "../../../utils/furigana";
import { getChineseLyricsPresentation } from "../../../utils/chinese-conversion";
import type { LyricsChineseConversion } from "../../../utils/chinese-conversion";

import { detectTextLanguage } from "../../../utils/text-language";
import { applyTextLanguage, getTextLanguageTag } from "../../../utils/text-presentation";
import { freezeMeasuredLyricRows, wrapOversizedLyricReadings } from "../../../utils/lyric-wrapping";
import { escapeHtml } from "../../../utils/escape-html";
import { renderLyricLineContent } from "./rendering";
import {
    buildLyricsTimeline,
    createRichLineLookup,
    findActiveInterlude,
    findActiveLineIndex,
    getInterludeBreatheDuration,
} from "./timeline";
import type { LyricInterlude, TimedLyricLine } from "./timeline";

type LyricLine = EnhancedLyricLine;
type LyricsTrack = TrackInfo & {
    uri: string;
    image?: string;
};
type SpotifyLyricsApiResponse = {
    error?: unknown;
    code?: number | string;
    lyrics?: { lines?: unknown[] };
};
type KaraokeWordRenderState = {
    node: HTMLElement;
    time: number;
    effectiveEnd: number;
    effectiveDuration: number;
    peakGlow: number;
    releaseDuration: number;
    animation: Animation | null;
    visualState: number;
};
type KaraokeFuriganaRenderState = {
    node: HTMLElement;
    time: number;
    duration: number;
    releaseDuration: number;
    animation: Animation | null;
};
type LyricTransform = {
    top: number;
    scale: number;
    blur: number;
    opacity: number;
    delay: number;
    translate: number;
};
type LyricsDiagnostics = {
    total: number;
    timed: number;
    translations: number;
    romanizations: number;
    karaoke: number;
};
type BridgeLease = {
    count: number;
    generation: number;
    timer: ReturnType<typeof setInterval>;
    ready: Promise<boolean>;
};

export class Lyrics {
    private static readonly coordinator = new LyricsCoordinator();
    private static richLineLookup: ReturnType<typeof createRichLineLookup> | null = null;
    private static richActive = new Set<number>();
    private static lastRichLayoutProgress: number | null = null;
    private static lastRichLayoutClock = 0;
    private static lastRichLayoutPlaying = false;
    private static richAnimations = new Set<number>();
    private static baseLineHeights: number[] = [];
    private static backgroundHeights: number[] = [];
    private static richDecisionInFlight = false;
    private static richFallbackAuthorized = false;
    private static currentRichEntry: LyricsCacheEntry | null = null;
    private static pendingRichEntry: LyricsCacheEntry | null = null;
    private static appleCandidate: LyricsCacheEntry | null = null;
    private static ordinaryCandidate: LyricLine[] | null = null;
    private static readonly REQUEST_TIMEOUT_MS = 10000;
    private static readonly REFETCH_DELAYS_MS = [15000, 45000, 120000];
    private static readonly SHARED_SYNC_POLL_MS = 1000;
    private static readonly SHARED_SYNC_MAX_POLL_MS = 5000;
    private static readonly LINE_GAP_PX = 22;
    private static readonly INTERLUDE_HEIGHT_PX = 16;
    private static readonly LINE_RENDER_OVERSCAN = 0.5;
    private static readonly VIEWPORT_FADE_FRACTION = 0.06;
    private static readonly QQ_MUSIC_RENDER_ADVANCE_MS = 200;
    private static readonly spotifyRequests = new Map<string, Promise<LyricLine[]>>();
    private static readonly enhancedRequests = new Map<string, Promise<LyricLine[]>>();
    private static readonly prefetchedTrackUris = new Set<string>();
    private static container: HTMLElement | null = null;
    private static lyricsRoot: HTMLElement | null = null;
    private static lineNodes: HTMLElement[] = [];
    private static timedLines: TimedLyricLine[] = [];
    private static interludes: LyricInterlude[] = [];
    private static activeInterlude: LyricInterlude | null = null;
    private static interludeNode: HTMLElement | null = null;
    private static interludeDotNodes: HTMLElement[] = [];
    private static interludeDotsVisible = false;
    private static karaokeWordsByLine: KaraokeWordRenderState[][] = [];
    private static karaokeFuriganaByLine: KaraokeFuriganaRenderState[][] = [];
    private static lineHeights: number[] = [];
    private static containerHeight = 0;
    private static lines: LyricLine[] = [];
    private static dictionaryFurigana: Array<FuriganaRenderData | null> = [];
    private static activeIndex = -1;
    private static lineContentNodes: (HTMLElement | null)[] = [];
    private static lineBackgroundNodes: (HTMLElement | null)[] = [];
    private static lineOutsideViewport: boolean[] = [];
    private static updateTimer: ReturnType<typeof setTimeout> | null = null;
    private static updateFrame: number | null = null;
    private static playbackClockProgress: number | null = null;
    private static lastRawPlaybackProgress: number | null = null;
    private static playbackClockDrift = 0;
    private static karaokeAnimationLine = -1;
    private static karaokeAnimationsPlaying = false;
    private static karaokePropertiesRegistered = false;
    private static lastKaraokeProgress: number | null = null;
    private static lastKaraokeClockTime = 0;
    private static resizeObserver: ResizeObserver | null = null;
    private static lastMeasuredFontSize = 0;
    private static isSynced = false;
    private static lastStatus: "synced" | "unsynced" | "unavailable" | "loading" = "unavailable";
    private static diagnostics: LyricsDiagnostics = {
        total: 0,
        timed: 0,
        translations: 0,
        romanizations: 0,
        karaoke: 0,
    };
    private static loadSequence = 0;
    private static currentTrackUri: string | null = null;
    private static interludeBpm: number | null = null;
    private static interludeBpmTrackUri: string | null = null;
    private static refetchAttempt = 0;
    private static refetchTimer: ReturnType<typeof setTimeout> | null = null;
    private static sharedSyncTimer: ReturnType<typeof setTimeout> | null = null;
    private static sharedSyncInFlight = false;
    private static sharedSyncMissCount = 0;
    private static lastSharedSyncSignature: string | null = null;
    private static renderedLyricsSignature: string | null = null;
    private static dictionaryFuriganaRequestSignature: string | null = null;
    private static readonly dictionaryFuriganaRequests = new Map<
        string,
        Promise<FuriganaRenderData[]>
    >();
    private static authoritativeRevision = 0;
    private static bridgeLeaseGeneration = 0;
    private static lyricsInteractionTimer: ReturnType<typeof setTimeout> | null = null;
    private static lyricsInteractionActive = false;
    private static lyricsPointerInside = false;
    private static hoveredLine: HTMLElement | null = null;
    private static manualScrollActive = false;
    private static manualScrollTargetPosition = -1;
    private static manualScrollRenderPosition = -1;
    private static manualScrollFrame: number | null = null;
    private static manualLayouts = new Map<number, LyricTransform[]>();
    private static manualLayoutReducedMotion: boolean | null = null;
    private static manualLayoutFontSize = 0;
    private static layoutScale = 1;
    private static lineRightSpaces: number[] = [];
    private static wrappingTemplates = new WeakMap<HTMLElement, string>();
    private static readonly bridgeLeases = new Map<string, BridgeLease>();

    private static onVisibilityChange?: () => void;

    static attach(container: HTMLElement, onVisibilityChange?: () => void) {
        this.container = container;
        this.onVisibilityChange = onVisibilityChange;
        void preloadOfflineFuriganaDictionary();
    }

    static teardown() {
        this.stopLoop();
        this.coordinator.stop();
        this.appleCandidate = null;
        this.ordinaryCandidate = null;
        this.currentRichEntry = null;
        this.pendingRichEntry = null;
        this.richLineLookup = null;
        this.richActive.clear();
        DOM.container.classList.remove("lyrics-has-translation");
        this.cancelKaraokeAnimations();
        this.resetLyricsInteraction(false);
        this.lines = [];
        this.dictionaryFurigana = [];
        this.lineNodes = [];
        this.lineContentNodes = [];
        this.lineBackgroundNodes = [];
        this.lineOutsideViewport = [];
        this.timedLines = [];
        this.interludes = [];
        this.activeInterlude = null;
        this.interludeNode = null;
        this.interludeDotNodes = [];
        this.interludeDotsVisible = false;
        this.karaokeWordsByLine = [];
        this.karaokeFuriganaByLine = [];
        this.lineHeights = [];
        this.lineRightSpaces = [];
        this.containerHeight = 0;
        this.activeIndex = -1;
        this.stopResizeObserver();
        this.lastMeasuredFontSize = 0;
        this.lyricsRoot = null;
        this.container = null;
        this.onVisibilityChange = undefined;
        this.isSynced = false;
        this.lastStatus = "unavailable";
        this.resetDiagnostics();
        this.currentTrackUri = null;
        this.interludeBpm = null;
        this.interludeBpmTrackUri = null;
        this.clearRefetch();
        this.stopSharedCacheSync();
        this.stopAllBridgeLeases();
        this.renderedLyricsSignature = null;
        this.dictionaryFuriganaRequestSignature = null;
        this.prefetchedTrackUris.clear();
        this.spotifyRequests.clear();
        this.enhancedRequests.clear();
        this.dictionaryFuriganaRequests.clear();
        this.authoritativeRevision += 1;
        this.loadSequence += 1;
    }

    static toggleLyrics() {
        DOM.container.classList.toggle("lyrics-hide-force");
        this.onVisibilityChange?.();
    }

    private static setUnavailable(unavailable: boolean) {
        if (DOM.container.classList.contains("lyrics-unavailable") === unavailable) return;
        DOM.container.classList.toggle("lyrics-unavailable", unavailable);
        this.onVisibilityChange?.();
    }

    static async refreshCurrentLyrics() {
        const trackUri = Spicetify.Player.data?.item?.uri;
        if (!trackUri) return false;
        if (this.getRefreshBlockedReason()) return false;
        await this.loadLyrics(trackUri, "all");
        return this.lastStatus === "synced" || this.lastStatus === "unsynced";
    }

    static refreshRenderedFurigana() {
        if (!this.container || !this.lines.length) return;
        this.dictionaryFurigana = [];
        this.dictionaryFuriganaRequestSignature = null;
        this.renderLines();
    }

    static getRefreshBlockedReason() {
        if (this.lines.some((line) => line.presentation))
            return this.currentRichEntry &&
                getEffectiveCacheSource(this.currentRichEntry) === "manual"
                ? "manual-selection"
                : null;
        const trackUri = Spicetify.Player.data?.item?.uri;
        if (!trackUri) return null;
        const kinds: LyricsCacheKind[] = ["spotify", "enhanced", "enhanced-relaxed"];
        return kinds.some(
            (kind) =>
                getEffectiveCacheSource(getCachedLyricsFullEntry(trackUri, kind)) === "manual",
        )
            ? "manual-selection"
            : null;
    }

    static async loadLyrics(
        trackUri?: string,
        force: "none" | "enhanced" | "all" = "none",
        retry = false,
    ) {
        if (trackUri !== this.currentTrackUri) {
            this.clearRefetch();
            this.refetchAttempt = 0;
            this.currentTrackUri = trackUri ?? null;
            this.appleCandidate = null;
            this.ordinaryCandidate = null;
            this.currentRichEntry = null;
            this.lastSharedSyncSignature = null;
        }
        this.pendingRichEntry = null;
        this.coordinator.setCurrent(trackUri ?? "");
        const sequence = ++this.loadSequence;
        if (!CFM.get("lyricsDisplay") || !trackUri) {
            this.stopSharedCacheSync();
            this.renderStatus("Lyrics unavailable", true);
            return;
        }
        this.loadInterludeTempo(trackUri);
        const bypassAutomaticSharedCache = force !== "none" && !retry;
        if (bypassAutomaticSharedCache) this.stopSharedCacheSync();
        else this.startSharedCacheSync();
        if (force !== "none") {
            deleteCachedLyrics(
                trackUri,
                force === "enhanced" ? this.getEnhancedCacheKind() : undefined,
            );
        }
        let releaseLease: (() => void) | undefined;
        try {
            const track = this.getCurrentTrack(trackUri);
            const authority = this.authoritativeRevision;
            this.richDecisionInFlight = true;
            const onLate = (entry: LyricsCacheEntry) => {
                if (
                    this.isCurrentLoad(sequence) &&
                    this.isCurrentTrack(trackUri) &&
                    this.authoritativeRevision === authority
                ) {
                    if (!this.isSynced || !this.lines.length) this.applyRichEntry(entry);
                    else this.pendingRichEntry = entry;
                }
            };
            const [cachedApple, shared] = await Promise.all([
                this.coordinator.activate(track, () => this.getSpotifyLyrics(track), onLate, true),
                this.bestSharedPreferredEntry(track),
            ]);
            if (!this.isCurrentLoad(sequence)) return;
            const cachedLines = this.getPreparedLyricsFromCache(track);
            const sharedLines = shared && this.linesForEntry(shared);
            const useShared =
                shared &&
                (getEffectiveCacheSource(shared) === "manual" ||
                    (!bypassAutomaticSharedCache &&
                        (!cachedLines?.length ||
                            this.compareLyricsQuality(sharedLines ?? [], cachedLines) >= 0)));
            this.ordinaryCandidate = useShared ? sharedLines : cachedLines;
            if (cachedApple) this.appleCandidate = cachedApple;
            if (
                cachedApple &&
                !shared?.hidden &&
                (!useShared ||
                    getEffectiveCacheSource(shared) !== "manual" ||
                    CFM.get("lyricsSource") === "apple-music") &&
                this.prefersAppleCandidate()
            ) {
                this.richDecisionInFlight = false;
                this.applyRichEntry(cachedApple);
                return;
            }
            if (useShared || shared?.hidden) {
                this.richDecisionInFlight = false;
                if (shared.hidden || getEffectiveCacheSource(shared) === "manual") {
                    this.appleCandidate = null;
                    this.pendingRichEntry = null;
                }
                this.rememberSharedSignature(trackUri, shared);
                this.applySharedLyricsEntry(trackUri, shared, true);
                return;
            }
            if (cachedLines?.length) {
                this.richDecisionInFlight = false;
                this.applyLines(cachedLines);
                this.clearRefetch();
                this.refetchAttempt = 0;
                return;
            }

            releaseLease = await this.beginBridgeLease(trackUri);
            if (!this.isCurrentLoad(sequence)) return;
            const apple = await this.coordinator.activate(
                track,
                () => this.getSpotifyLyrics(track),
                onLate,
            );
            if (!this.isCurrentLoad(sequence)) return;
            this.richDecisionInFlight = false;
            if (apple) {
                this.appleCandidate = apple;
                if (this.prefersAppleCandidate()) {
                    this.applyRichEntry(apple);
                    return;
                }
            }
            if (cachedLines !== null) {
                this.renderStatus("Lyrics unavailable", true);
                this.scheduleRefetch(trackUri, "all");
                return;
            }
            this.lastStatus = "loading";
            this.renderStatus("Loading lyrics…", false);
            const lines = await this.getPreparedLyrics(track, true, bypassAutomaticSharedCache);
            if (!this.isCurrentLoad(sequence)) return;
            if (!lines.length) {
                this.renderStatus("Lyrics unavailable", true);
                this.scheduleRefetch(trackUri, "all");
                return;
            }
            this.applyLines(lines);
            if (
                CFM.get("thirdPartyLyrics") &&
                this.shouldRetryThirdParty(getThirdPartyLyricsDebug())
            ) {
                this.scheduleRefetch(trackUri, "enhanced");
            } else {
                this.clearRefetch();
                this.refetchAttempt = 0;
            }
        } catch {
            if (!this.isCurrentLoad(sequence)) return;
            this.richDecisionInFlight = false;
            this.renderStatus("Lyrics unavailable", true);
            this.scheduleRefetch(trackUri, "all");
        } finally {
            releaseLease?.();
            if (
                bypassAutomaticSharedCache &&
                this.isCurrentTrack(trackUri) &&
                CFM.get("lyricsDisplay") &&
                this.container
            ) {
                this.startSharedCacheSync();
            }
        }
    }

    static prefetchNextLyrics() {
        if (!CFM.get("lyricsDisplay")) return;
        if (Spicetify.Player.getRepeat() === 2) {
            this.coordinator.setNext(null);
            return;
        }

        const nextTrack = this.getNextTrack();
        this.coordinator.setNext(nextTrack?.uri ?? null);
        const currentUri = Spicetify.Player.data?.item?.uri;
        if (!nextTrack || nextTrack.uri === currentUri) return;
        if (this.prefetchedTrackUris.has(nextTrack.uri)) return;
        // An already-prepared extension entry needs no bridge round trip.
        if (
            CFM.get("lyricsSource") === "standard" &&
            this.getPreparedLyricsFromCache(nextTrack) !== null
        )
            return;
        this.prefetchedTrackUris.add(nextTrack.uri);
        void this.prefetchNextLyricsFromBestSource(nextTrack).catch((err) => {
            this.prefetchedTrackUris.delete(nextTrack.uri);
            console.debug("Unable to prefetch next track lyrics", err);
        });
    }

    static syncPlaybackProgress() {
        if (!this.isSynced || !this.container) return;
        this.updateActive(this.getSynchronizedPlaybackProgress());
    }

    private static async prefetchNextLyricsFromBestSource(track: LyricsTrack) {
        const [apple, shared] = await Promise.all([
            this.coordinator.prepareCached(track),
            this.bestSharedPreferredEntry(track),
        ]);
        if (shared) {
            setCachedLyrics(
                track.uri,
                shared.kind,
                shared.lines,
                shared.debug,
                false,
                this.cacheEntryMetadata(shared),
            );
            return;
        }
        if (apple?.status === "ready" || this.getPreparedLyricsFromCache(track)?.length) return;
        const prepared = await Promise.race([
            this.coordinator.prepare(track, () => this.getSpotifyLyrics(track)),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
        ]);
        if (prepared?.status !== "ready") await this.getPreparedLyrics(track, false);
    }

    // ---- internal helpers ----

    private static getPreparedLyricsFromCache(track: LyricsTrack) {
        const kinds: LyricsCacheKind[] = CFM.get("thirdPartyLyrics")
            ? [this.getEnhancedCacheKind(), "enhanced", "enhanced-relaxed", "spotify"]
            : ["spotify"];
        let best: LyricsCacheEntry | null = null;
        for (const kind of new Set(kinds)) {
            const entry = getCachedLyricsFullEntry(track.uri, kind);
            if (!entry || !this.isPreferredCacheEntry(entry)) continue;
            if (getEffectiveCacheSource(entry) === "manual") return this.linesForEntry(entry);
            if (!best || this.compareLyricsQuality(entry.lines, best.lines) > 0) best = entry;
        }
        return best ? this.linesForEntry(best) : null;
    }

    private static async getPreparedLyrics(
        track: LyricsTrack,
        publishDebug: boolean,
        waitForEnhancement = false,
    ) {
        const authorityRevision = this.authoritativeRevision;
        const thirdPartyEnabled = Boolean(CFM.get("thirdPartyLyrics"));
        const relaxedMatching = Boolean(CFM.get("relaxedLyricsMatching"));
        const kind: LyricsCacheKind = thirdPartyEnabled ? this.getEnhancedCacheKind() : "spotify";
        const cached = getCachedLyricsFullEntry(track.uri, kind);
        let automaticFallback: LyricsCacheEntry | null = null;
        if (kind !== "spotify") {
            const selected = this.selectBestCachedLyrics(cached, false);
            if (selected !== null && this.isPreferredCacheEntry(selected)) {
                if (publishDebug) {
                    this.publishCachedDebug(track.uri);
                }
                return this.linesForEntry(selected);
            }
            automaticFallback = this.selectBestCachedLyrics(cached, true);
        }
        if (cached !== null && this.isPreferredCacheEntry(cached)) {
            if (publishDebug && kind !== "spotify") this.publishCachedDebug(track.uri);
            return this.linesForEntry(cached);
        }
        const spotifyLines = await this.getSpotifyLyrics(track);
        if (
            this.authoritativeRevision !== authorityRevision &&
            (this.currentTrackUri === null || this.isCurrentTrack(track.uri))
        )
            return [];
        if (
            !thirdPartyEnabled ||
            !track.title ||
            !track.duration ||
            (!track.artists && !track.album)
        ) {
            return spotifyLines;
        }

        const enhancedCached = getCachedLyricsFullEntry(track.uri, kind);
        if (enhancedCached !== null && this.isPreferredCacheEntry(enhancedCached)) {
            if (publishDebug) this.publishCachedDebug(track.uri);
            return this.linesForEntry(enhancedCached);
        }
        const requestKey = `${kind}:${track.uri}`;
        const pending = this.enhancedRequests.get(requestKey);
        if (pending) {
            if (spotifyLines.length && !waitForEnhancement) return spotifyLines;
            const lines = await pending;
            if (publishDebug) this.publishCachedDebug(track.uri);
            return lines;
        }

        let debugSnapshot: ThirdPartyLyricsDebug | undefined;
        const releaseLease = await this.beginBridgeLease(track.uri);
        const request = enhanceWithThirdPartyLyrics(
            spotifyLines,
            track,
            relaxedMatching,
            publishDebug,
            (debug) => {
                debugSnapshot = debug;
            },
        )
            .then((lines) => {
                const sourceName = this.thirdPartySourceName(debugSnapshot);
                const resolvedLines =
                    lines.length || !automaticFallback
                        ? this.applySourceTimingCorrection(lines, sourceName)
                        : this.linesForEntry(automaticFallback);
                const canPublish =
                    !this.isCurrentTrack(track.uri) ||
                    this.authoritativeRevision === authorityRevision ||
                    (CFM.get("lyricsSource") === "auto" &&
                        this.currentRichEntry &&
                        getEffectiveCacheSource(this.currentRichEntry) !== "manual" &&
                        compareLyricsPreference(
                            resolvedLines,
                            this.lines,
                            "standard",
                            "apple-music",
                        ) > 0);
                if (!this.shouldRetryThirdParty(debugSnapshot)) {
                    setCachedLyrics(track.uri, kind, lines, debugSnapshot, canPublish, {
                        source: "plugin",
                        cacheSource: "plugin",
                        sourceName,
                        isManualSelection: false,
                        cachedWithoutPlugin: false,
                        metadata: this.cacheMetadataForTrack(track),
                        offsetMilliseconds: 0,
                        timingOffsetApplied: false,
                    });
                }
                // Third-party enrichment can take several seconds. Keep the base Spotify
                // lyrics visible, then replace them in place once richer data is ready.
                if (
                    this.isCurrentTrack(track.uri) &&
                    canPublish &&
                    resolvedLines.length &&
                    (!this.lines.length ||
                        this.compareLyricsQuality(resolvedLines, this.lines) >= 0)
                ) {
                    this.applyLines(resolvedLines);
                }
                return resolvedLines;
            })
            .finally(() => {
                if (this.enhancedRequests.get(requestKey) === request) {
                    this.enhancedRequests.delete(requestKey);
                }
                releaseLease();
            });
        this.enhancedRequests.set(requestKey, request);
        return spotifyLines.length && !waitForEnhancement ? spotifyLines : request;
    }

    private static publishCachedDebug(trackUri: string) {
        const debug = getCachedLyricsDebug(trackUri, this.getEnhancedCacheKind());
        if (debug) publishThirdPartyLyricsDebug(debug, true);
    }

    private static thirdPartySourceName(debug?: ThirdPartyLyricsDebug) {
        if (debug?.matchedSong?.startsWith("网易云")) return "NetEase";
        if (debug?.matchedSong?.startsWith("QQ 音乐")) return "QQMusic";
        return "Spotify";
    }

    private static async bestSharedPreferredEntry(track: LyricsTrack) {
        // LyricShiori converts its current local selection to the requested
        // kind, so one request is sufficient for both replacement and offset
        // updates. Querying every cache kind would triple synchronous LRCS I/O.
        const kind = CFM.get("thirdPartyLyrics") ? this.getEnhancedCacheKind() : "spotify";
        const entry = await getSharedCachedLyrics(
            track.uri,
            kind,
            this.cacheMetadataForTrack(track),
        );
        if (entry && consumeSharedManualReset(entry)) {
            if (this.isCurrentTrack(track.uri)) {
                this.authoritativeRevision += 1;
                this.loadSequence += 1;
                this.renderStatus("Loading lyrics…", false);
                void this.loadLyrics(track.uri, "none");
            }
            return null;
        }
        return entry && (entry.hidden || entry.lines.length > 0) ? entry : null;
    }

    private static isPreferredCacheEntry(entry: LyricsCacheEntry) {
        const source = getEffectiveCacheSource(entry);
        if (source === "manual") return true;
        if (source === "without-plugin") return entry.lines.length > 0;
        if (entry.kind === "spotify") return entry.lines.length > 0;

        // LyricShiori can expose the Spotify base entry under the requested
        // enhanced cache kind. It is a useful fallback, but it must not be
        // treated as completed enrichment or the provider request is skipped.
        const sourceName = entry.sourceName?.trim().toLowerCase();
        return entry.debug?.status === "matched" || Boolean(sourceName && sourceName !== "spotify");
    }

    private static selectBestCachedLyrics(
        cached: LyricsCacheEntry | null,
        allowAutomatic: boolean,
    ) {
        if (cached === null) return null;
        const source = getEffectiveCacheSource(cached);
        if (source === "manual" || source === "plugin" || allowAutomatic) return cached;
        return null;
    }

    private static linesForEntry(entry: LyricsCacheEntry): LyricLine[] {
        const configuredOffset = Number(entry.offsetMilliseconds ?? 0);
        const manualOffset =
            !entry.timingOffsetApplied && Number.isFinite(configuredOffset) ? configuredOffset : 0;
        const providerOffset = this.sourceTimingCorrection(entry.sourceName);
        return this.applyTimingOffset(entry.lines, manualOffset + providerOffset);
    }

    private static applySourceTimingCorrection(lines: LyricLine[], sourceName?: string) {
        return this.applyTimingOffset(lines, this.sourceTimingCorrection(sourceName));
    }

    private static sourceTimingCorrection(sourceName?: string) {
        return sourceName?.trim().toLowerCase() === "qqmusic" ? this.QQ_MUSIC_RENDER_ADVANCE_MS : 0;
    }

    private static applyTimingOffset(lines: LyricLine[], offset: number) {
        if (!Number.isFinite(offset) || offset === 0) return lines;
        return lines.map((line) => ({
            ...line,
            time: typeof line.time === "number" ? line.time - offset : line.time,
            presentation: line.presentation
                ? { ...line.presentation, end: line.presentation.end - offset / 1000 }
                : undefined,
            words: line.words?.map((word) => ({
                ...word,
                time: word.time - offset,
            })),
            backgrounds: line.backgrounds
                ? this.applyTimingOffset(line.backgrounds, offset)
                : undefined,
        }));
    }

    private static cacheEntryMetadata(entry: LyricsCacheEntry) {
        return {
            metadata: entry.metadata,
            cacheSource: entry.cacheSource,
            source: entry.source,
            sourceName: entry.sourceName,
            isManualSelection: entry.isManualSelection,
            cachedWithoutPlugin: entry.cachedWithoutPlugin,
            offsetMilliseconds: entry.offsetMilliseconds,
            timingOffsetApplied: entry.timingOffsetApplied,
            hidden: entry.hidden,
            desktopLyricsColors: entry.desktopLyricsColors,
        };
    }

    private static startSharedCacheSync() {
        if (!CFM.get("sharedLyricsBridge") || this.sharedSyncTimer) return;
        const poll = () => {
            this.sharedSyncTimer = null;
            void this.syncSharedCacheForCurrentTrack().finally(() => {
                if (!CFM.get("sharedLyricsBridge") || !this.currentTrackUri) return;
                const delay = Math.min(
                    this.SHARED_SYNC_POLL_MS * 2 ** this.sharedSyncMissCount,
                    this.SHARED_SYNC_MAX_POLL_MS,
                );
                this.sharedSyncTimer = setTimeout(poll, delay);
            });
        };
        this.sharedSyncTimer = setTimeout(poll, 0);
    }

    private static stopSharedCacheSync() {
        if (this.sharedSyncTimer) {
            clearTimeout(this.sharedSyncTimer);
            this.sharedSyncTimer = null;
        }
        this.sharedSyncInFlight = false;
        this.sharedSyncMissCount = 0;
        this.lastSharedSyncSignature = null;
    }

    private static async syncSharedCacheForCurrentTrack() {
        if (
            this.richDecisionInFlight ||
            this.sharedSyncInFlight ||
            !CFM.get("lyricsDisplay") ||
            !CFM.get("sharedLyricsBridge")
        ) {
            return;
        }
        const trackUri = this.currentTrackUri;
        if (!trackUri || !this.isCurrentTrack(trackUri)) return;
        this.confirmDisplayedSelection();
        this.sharedSyncInFlight = true;
        const sequence = this.loadSequence;
        try {
            const track = this.getCurrentTrack(trackUri);
            const displayingRich = this.lines.some((line) => line.presentation);
            const [rich, entry] = await Promise.all([
                CFM.get("lyricsSource") === "standard"
                    ? null
                    : this.coordinator.refresh(track).catch(() => null),
                this.bestSharedPreferredEntry(track),
            ]);
            if (
                !this.isCurrentTrack(trackUri) ||
                !this.isCurrentLoad(sequence) ||
                this.richDecisionInFlight
            )
                return;
            const manualStandard =
                entry &&
                getEffectiveCacheSource(entry) === "manual" &&
                CFM.get("lyricsSource") !== "apple-music";
            if (
                entry?.hidden ||
                manualStandard ||
                rich?.status === "standard" ||
                rich?.status === "hidden"
            ) {
                this.appleCandidate = null;
                this.pendingRichEntry = null;
            } else {
                if (rich?.entry) this.appleCandidate = rich.entry;
                if (
                    entry?.lines.length &&
                    (!this.ordinaryCandidate?.length ||
                        this.compareLyricsQuality(entry.lines, this.ordinaryCandidate) >= 0)
                ) {
                    this.ordinaryCandidate = this.linesForEntry(entry);
                }
                if (this.appleCandidate && this.prefersAppleCandidate()) {
                    if (rich?.entry) {
                        if (displayingRich || !this.isSynced || !this.lines.length)
                            this.applyRichEntry(rich.entry);
                        else this.pendingRichEntry = rich.entry;
                    }
                    return;
                }
                this.pendingRichEntry = null;
            }
            if (displayingRich && entry) {
                this.richFallbackAuthorized = true;
                this.lastSharedSyncSignature = null;
            }
            const signature = entry ? this.cacheEntrySignature(entry) : null;
            if (!signature) {
                // Only publish local state after the bridge read has had a
                // chance to deliver a Shiori reset tombstone. This both keeps
                // warm plugin caches available to a newly started Shiori and
                // prevents stale manual entries from racing a reset.
                const kind = CFM.get("thirdPartyLyrics") ? this.getEnhancedCacheKind() : "spotify";
                const local = getCachedLyricsFullEntry(trackUri, kind);
                if (local && this.isPreferredCacheEntry(local)) {
                    syncCachedLyricsToShared(local);
                }
                this.sharedSyncMissCount = Math.min(this.sharedSyncMissCount + 1, 3);
                this.lastSharedSyncSignature = null;
                return;
            }
            if (signature === this.lastSharedSyncSignature) {
                this.sharedSyncMissCount = Math.min(this.sharedSyncMissCount + 1, 3);
                return;
            }
            this.sharedSyncMissCount = 0;
            this.lastSharedSyncSignature = signature;
            this.applySharedLyricsEntry(trackUri, entry);
        } finally {
            this.sharedSyncInFlight = false;
        }
    }

    private static cacheEntrySignature(entry: LyricsCacheEntry) {
        const colors = entry.desktopLyricsColors;
        const colorSignature = colors
            ? [
                  colors.preset ?? "",
                  colors.unplayedColor,
                  colors.playedColor,
                  colors.outlineColor,
              ].join(",")
            : "";
        return [
            entry.kind,
            getEffectiveCacheSource(entry),
            entry.source ?? "",
            entry.sourceName ?? "",
            entry.cachedAt,
            entry.expiresAt,
            entry.offsetMilliseconds ?? 0,
            entry.timingOffsetApplied === true ? "applied" : "pending",
            entry.hidden === true ? "hidden" : "visible",
            entry.manualResetAt ?? 0,
            colorSignature,
            this.linesSignature(this.linesForEntry(entry)),
        ].join("|");
    }

    private static rememberSharedSignature(trackUri: string, entry: LyricsCacheEntry) {
        if (this.currentTrackUri === trackUri) {
            this.lastSharedSyncSignature = this.cacheEntrySignature(entry);
        }
    }

    private static applySharedLyricsEntry(
        trackUri: string,
        entry: LyricsCacheEntry,
        initialLoad = false,
    ) {
        if (!this.isCurrentTrack(trackUri)) return;
        const lines = this.linesForEntry(entry);
        if (entry.hidden === true) {
            this.pendingRichEntry = null;
            // A Shiori hide action is always authoritative and must cancel any
            // in-flight fetch that could otherwise make lyrics visible again.
            this.authoritativeRevision += 1;
            this.loadSequence += 1;
            setCachedLyrics(
                trackUri,
                entry.kind,
                entry.lines,
                entry.debug,
                false,
                this.cacheEntryMetadata(entry),
            );
            if (this.lines.some((line) => line.presentation)) {
                this.lines = [];
                this.richActive.clear();
                this.pendingRichEntry = null;
                this.renderedLyricsSignature = null;
            }
            this.renderStatus("Lyrics unavailable", true);
            this.clearRefetch();
            this.refetchAttempt = 0;
            return;
        }
        if (!lines.length || (!initialLoad && !this.shouldApplySharedLyricsEntry(entry, lines)))
            return;
        if (getEffectiveCacheSource(entry) === "manual") {
            this.pendingRichEntry = null;
            // Only an explicit manual choice may invalidate an in-flight local
            // enrichment request. Automatic bridge entries can render in the
            // meantime, but the richer provider result must still be allowed
            // to replace them when it arrives.
            this.authoritativeRevision += 1;
            this.loadSequence += 1;
        }
        setCachedLyrics(
            trackUri,
            entry.kind,
            entry.lines,
            entry.debug,
            false,
            this.cacheEntryMetadata(entry),
        );
        if (entry.debug) publishThirdPartyLyricsDebug(entry.debug, true);
        this.applyLines(lines);
        this.clearRefetch();
        this.refetchAttempt = 0;
    }

    private static shouldApplySharedLyricsEntry(entry: LyricsCacheEntry, lines: LyricLine[]) {
        // A manual Shiori selection (including an offset adjustment) always
        // wins. Plugin entries, however, can briefly lag behind the local
        // third-party enrichment pipeline; do not let that stale base version
        // downgrade the currently rendered rich lyrics.
        if (this.lines.some((line) => line.presentation) && !this.richFallbackAuthorized)
            return false;
        this.richFallbackAuthorized = false;
        if (getEffectiveCacheSource(entry) === "manual" || !this.lines.length) return true;
        return this.compareLyricsQuality(lines, this.lines) >= 0;
    }

    private static lineSignature(line: LyricLine) {
        return [
            line.time ?? "",
            line.duration ?? "",
            line.text,
            line.translation ?? "",
            line.romanization ?? "",
            line.furigana ?? "",
            JSON.stringify(line.presentation ?? null),
            JSON.stringify(line.backgrounds ?? null),
            ...(line.words ?? []).map((word) => [word.time, word.duration, word.text].join(",")),
        ].join("\u001f");
    }

    private static linesSignature(lines: LyricLine[]) {
        return [lines.length, ...lines.map((line) => this.lineSignature(line))].join("|");
    }

    private static cacheMetadataForTrack(track: LyricsTrack) {
        return {
            title: track.title,
            artist: track.artists,
            album: track.album,
            duration: track.duration,
            translationLanguages: [],
        };
    }

    private static compareLyricsQuality(first: LyricLine[], second: LyricLine[]) {
        const left = this.lyricsQualityScore(first);
        const right = this.lyricsQualityScore(second);
        for (let i = 0; i < left.length; i += 1) {
            if (left[i] !== right[i]) return left[i] - right[i];
        }
        return 0;
    }

    private static lyricsQualityScore(lines: LyricLine[]) {
        return lyricsPreferenceScore(
            lines,
            lines.some((line) => line.presentation) ? "apple-music" : "standard",
        );
    }

    private static getEnhancedCacheKind(): LyricsCacheKind {
        return CFM.get("relaxedLyricsMatching") ? "enhanced-relaxed" : "enhanced";
    }

    private static hasKaraokeText(line: LyricLine) {
        return Boolean(line.words?.some((word) => word.text.trim()));
    }

    private static shouldRetryThirdParty(debug?: ThirdPartyLyricsDebug) {
        return debug?.status === "error" && !debug.matchedSong;
    }

    private static async getSpotifyLyrics(track: LyricsTrack) {
        const cached = getCachedLyricsFullEntry(track.uri, "spotify");
        if (
            cached !== null &&
            !cached.lines.length &&
            getEffectiveCacheSource(cached) === "plugin"
        ) {
            // Earlier builds saved transport/API failures as successful empty
            // Spotify results. Drop those entries so they cannot mask lyrics
            // that are available from Spotify now.
            deleteCachedLyrics(track.uri, "spotify");
        } else if (cached !== null && this.isPreferredCacheEntry(cached)) {
            return this.linesForEntry(cached);
        }
        const automaticFallback = cached?.lines.length ? cached : null;
        const pending = this.spotifyRequests.get(track.uri);
        if (pending) return pending;

        const trackId = track.uri.split(":").pop();
        if (!trackId) return [];
        const releaseLease = await this.beginBridgeLease(track.uri);
        const requestStartedAt = Date.now();
        const request = this.requestSpotifyLyrics(trackId, track.image)
            .then((response) => {
                const lines = this.normalizeLines(response.lyrics.lines);
                const authoritative = getCachedLyricsFullEntry(track.uri, "spotify");
                if (
                    authoritative &&
                    this.isPreferredCacheEntry(authoritative) &&
                    authoritative.cachedAt > requestStartedAt
                ) {
                    return this.linesForEntry(authoritative);
                }
                setCachedLyrics(track.uri, "spotify", lines, undefined, true, {
                    source: "plugin",
                    cacheSource: "plugin",
                    sourceName: "Spotify",
                    isManualSelection: false,
                    cachedWithoutPlugin: false,
                    metadata: this.cacheMetadataForTrack(track),
                    offsetMilliseconds: 0,
                    timingOffsetApplied: false,
                });
                return lines.length || !automaticFallback
                    ? lines
                    : this.linesForEntry(automaticFallback);
            })
            .catch((error) => {
                // Do not turn a failed request into a cached "no lyrics" result.
                // loadLyrics will retry with its normal backoff, and the next
                // attempt can still read Spotify's lyrics endpoint.
                console.warn("Unable to fetch Spotify lyrics", error);
                return automaticFallback ? this.linesForEntry(automaticFallback) : [];
            })
            .finally(() => {
                if (this.spotifyRequests.get(track.uri) === request) {
                    this.spotifyRequests.delete(track.uri);
                }
                releaseLease();
            });
        this.spotifyRequests.set(track.uri, request);
        return request;
    }

    private static async requestSpotifyLyrics(trackId: string, image?: string) {
        if (!image) throw new Error("Spotify track is missing its artwork for lyrics lookup");
        const params = new URLSearchParams({ format: "json", vocalRemoval: "false" });
        if (navigator.language) params.set("clientLanguage", navigator.language);
        const requestBuilder = Spicetify.Platform.Registry?.resolve(Symbol.for("RequestBuilder"));
        if (typeof requestBuilder?.build !== "function") {
            throw new Error("Spotify request builder is unavailable");
        }

        const request = requestBuilder
            .build()
            .withHost("https://spclient.wg.spotify.com/color-lyrics/v2")
            .withPath(`/track/${encodeURIComponent(trackId)}/image/${encodeURIComponent(image)}`)
            .withQueryParameters(Object.fromEntries(params.entries()))
            .withEndpointIdentifier("/track/{trackId}");
        const result = await this.withTimeout(
            request.send() as Promise<{ body: unknown }>,
            this.REQUEST_TIMEOUT_MS,
        );
        const response = (result as { body?: unknown } | null)?.body as
            | SpotifyLyricsApiResponse
            | null
            | undefined;
        if (
            !response ||
            typeof response !== "object" ||
            response.error ||
            (response.code !== undefined && Number(response.code) >= 400) ||
            !response.lyrics ||
            !Array.isArray(response.lyrics.lines)
        ) {
            throw new Error("Spotify returned an invalid lyrics response");
        }
        return response as SpotifyLyricsApiResponse & {
            lyrics: { lines: unknown[] };
        };
    }

    private static getCurrentTrack(uri: string): LyricsTrack {
        const item = Spicetify.Player.data?.item;
        const metadata = (item?.metadata ?? {}) as Partial<Record<string, string>>;
        return this.createTrack(
            uri,
            metadata,
            Spicetify.Player.data?.duration ?? Number(metadata.duration ?? 0),
            item?.images?.find((image) => image.label === "large")?.url ??
                item?.images?.[0]?.url ??
                metadata.image_xlarge_url,
        );
    }

    private static getNextTrack(): LyricsTrack | null {
        const queued = Spicetify.Queue?.nextTracks?.[0];
        if (!queued) return null;
        const contextTrack = queued.contextTrack ?? queued;
        const metadata = contextTrack.metadata ?? queued.metadata ?? {};
        const uri =
            contextTrack.uri ??
            contextTrack.link ??
            queued.uri ??
            metadata.uri ??
            metadata.track_uri;
        if (!uri || typeof uri !== "string") return null;
        const duration = Number(contextTrack.duration ?? queued.duration ?? metadata.duration ?? 0);
        const images = contextTrack.images ?? queued.images;
        return this.createTrack(
            uri,
            metadata,
            duration,
            images?.find((image: Spicetify.ImagesEntity) => image.label === "large")?.url ??
                images?.[0]?.url ??
                metadata.image_xlarge_url,
        );
    }

    private static createTrack(
        uri: string,
        metadata: Partial<Record<string, unknown>>,
        duration: number,
        image?: string,
    ): LyricsTrack {
        const title = `${metadata.title ?? ""}`.trim();
        const artists = Object.keys(metadata)
            .filter((key) => key.startsWith("artist_name"))
            .sort()
            .map((key) => metadata[key])
            .filter(Boolean)
            .join(", ");
        const album = `${metadata.album_title ?? metadata.album_name ?? ""}`.trim();
        return {
            uri,
            title,
            artists,
            album,
            duration: Number.isFinite(duration) ? duration : 0,
            image,
        };
    }

    private static withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
        return new Promise((resolve, reject) => {
            const timeoutId = setTimeout(
                () => reject(new Error("Lyrics request timed out")),
                timeoutMs,
            );
            promise.then(
                (value) => {
                    clearTimeout(timeoutId);
                    resolve(value);
                },
                (err) => {
                    clearTimeout(timeoutId);
                    reject(err);
                },
            );
        });
    }

    private static scheduleRefetch(trackUri: string, force: "enhanced" | "all") {
        if (this.refetchTimer || this.refetchAttempt >= this.REFETCH_DELAYS_MS.length) return;
        const delay = this.REFETCH_DELAYS_MS[this.refetchAttempt++];
        this.refetchTimer = setTimeout(() => {
            this.refetchTimer = null;
            if (
                this.currentTrackUri !== trackUri ||
                Spicetify.Player.data?.item?.uri !== trackUri
            ) {
                return;
            }
            void this.loadLyrics(trackUri, force, true);
        }, delay);
    }

    private static clearRefetch() {
        if (this.refetchTimer) {
            clearTimeout(this.refetchTimer);
            this.refetchTimer = null;
        }
    }

    private static async beginBridgeLease(trackUri: string) {
        if (!CFM.get("sharedLyricsBridge")) return () => {};
        let state = this.bridgeLeases.get(trackUri);
        if (state) {
            state.count += 1;
        } else {
            const generation = ++this.bridgeLeaseGeneration;
            const ready = setSharedBridgeLease(trackUri, true);
            const timer = setInterval(() => {
                if (this.bridgeLeases.get(trackUri)?.generation !== generation) return;
                void setSharedBridgeLease(trackUri, true);
            }, 5_000);
            state = { count: 1, generation, timer, ready };
            this.bridgeLeases.set(trackUri, state);
        }
        await state.ready;
        const generation = state.generation;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const current = this.bridgeLeases.get(trackUri);
            if (!current || current.generation !== generation) return;
            current.count = Math.max(current.count - 1, 0);
            if (current.count > 0) return;
            this.bridgeLeases.delete(trackUri);
            clearInterval(current.timer);
            void setSharedBridgeLease(trackUri, false);
        };
    }

    private static stopAllBridgeLeases() {
        for (const [trackUri, state] of this.bridgeLeases) {
            clearInterval(state.timer);
            this.bridgeLeases.delete(trackUri);
            void setSharedBridgeLease(trackUri, false);
        }
    }

    private static isCurrentLoad(sequence: number) {
        return sequence === this.loadSequence;
    }

    private static isCurrentTrack(trackUri: string) {
        return this.currentTrackUri === trackUri && Spicetify.Player.data?.item?.uri === trackUri;
    }

    private static renderStatus(text: string, unavailable: boolean) {
        if (!this.container) return;
        DOM.container.classList.remove("lyrics-has-translation");
        this.stopResizeObserver();
        this.cancelKaraokeAnimations();
        this.resetLyricsInteraction(false);
        this.lines = [];
        this.richLineLookup = null;
        this.dictionaryFurigana = [];
        this.lineNodes = [];
        this.lineContentNodes = [];
        this.lineBackgroundNodes = [];
        this.lineOutsideViewport = [];
        this.timedLines = [];
        this.interludes = [];
        this.activeInterlude = null;
        this.interludeNode = null;
        this.interludeDotNodes = [];
        this.interludeDotsVisible = false;
        this.karaokeWordsByLine = [];
        this.karaokeFuriganaByLine = [];
        this.lineHeights = [];
        this.lineRightSpaces = [];
        this.containerHeight = 0;
        this.activeIndex = -1;
        this.lastMeasuredFontSize = 0;
        this.lyricsRoot = null;
        this.renderedLyricsSignature = null;
        this.dictionaryFuriganaRequestSignature = null;
        this.isSynced = false;
        this.lastStatus = unavailable ? "unavailable" : "loading";
        this.resetDiagnostics();
        this.setUnavailable(unavailable);
        this.stopLoop();
        this.container.innerHTML = `<div class="lyrics-wrapper"><div class="lyrics-status">${escapeHtml(text)}</div></div>`;
        animateFeedback(this.container.querySelector(".lyrics-status"), [
            { opacity: 0 },
            { opacity: 1 },
        ]);
    }

    private static prefersAppleCandidate() {
        const apple = this.appleCandidate;
        if (!apple || CFM.get("lyricsSource") === "standard") return false;
        if (
            CFM.get("lyricsSource") === "apple-music" ||
            getEffectiveCacheSource(apple) === "manual"
        )
            return true;
        if (
            this.currentTrackUri &&
            (["spotify", "enhanced", "enhanced-relaxed"] as const).some(
                (kind) =>
                    getEffectiveCacheSource(
                        getCachedLyricsFullEntry(this.currentTrackUri, kind),
                    ) === "manual",
            )
        )
            return false;
        return (
            !this.ordinaryCandidate?.length ||
            compareLyricsPreference(
                apple.lines,
                this.ordinaryCandidate,
                "apple-music",
                "standard",
            ) >= 0
        );
    }

    private static confirmDisplayedSelection() {
        const uri = this.currentTrackUri;
        if (!uri || !this.isCurrentTrack(uri) || !this.lines.length) return;
        const track = this.getCurrentTrack(uri);
        if (this.currentRichEntry && this.lines.some((line) => line.presentation)) {
            void this.coordinator.confirmSelection(track, this.currentRichEntry);
            return;
        }
        const signature = this.linesSignature(this.lines);
        const cached = ([this.getEnhancedCacheKind(), "spotify"] as const)
            .map((kind) => getCachedLyricsFullEntry(uri, kind))
            .find((entry) => entry && this.linesSignature(this.linesForEntry(entry)) === signature);
        const now = Date.now();
        const entry: LyricsCacheEntry = {
            ...cached,
            trackUri: uri,
            kind: cached?.kind ?? this.getEnhancedCacheKind(),
            cachedAt: cached?.cachedAt ?? now,
            expiresAt: cached?.expiresAt ?? now + 86400000,
            lines: cached?.lines ?? this.lines,
            sourceFamily: "standard",
            metadata: this.cacheMetadataForTrack(track),
            sourceName: cached?.sourceName ?? "Spotify",
            cacheSource: cached?.cacheSource ?? "plugin",
            source: "plugin",
            offsetMilliseconds: cached?.offsetMilliseconds ?? 0,
            timingOffsetApplied: cached?.timingOffsetApplied ?? true,
        };
        void this.coordinator.confirmSelection(track, entry);
    }

    private static applyRichEntry(entry: LyricsCacheEntry) {
        this.appleCandidate = entry;
        this.pendingRichEntry = null;
        if (!this.prefersAppleCandidate()) return;
        const grouped = groupRichLines(this.linesForEntry(entry));
        this.currentRichEntry = entry;
        this.pendingRichEntry = null;
        if (
            this.linesSignature(grouped) === this.renderedLyricsSignature &&
            this.lyricsRoot?.isConnected
        ) {
            this.confirmDisplayedSelection();
            return;
        }
        // Taking over render authority also invalidates an ordinary enhancement
        // that was already in flight. Its result may be cached, not displayed.
        this.authoritativeRevision += 1;
        this.loadSequence += 1;
        traceLyricsBridge("bridge.apple-music", entry, `v2 ${entry.documentRevision ?? ""}`);
        this.clearRefetch();
        this.pendingRichEntry = null;
        this.lastSharedSyncSignature = null;
        // Never store a rich score into the ordinary cache key or echo it to v1.
        this.applyLines(grouped);
    }

    private static applyLines(lines: LyricLine[]) {
        const rich = lines.some((line) => line.presentation);
        if (!rich) {
            this.ordinaryCandidate = lines;
            if (this.appleCandidate && this.prefersAppleCandidate()) {
                this.applyRichEntry(this.appleCandidate);
                return;
            }
        }
        const signature = this.linesSignature(lines);
        if (signature === this.renderedLyricsSignature && this.lyricsRoot?.isConnected) {
            this.confirmDisplayedSelection();
            return;
        }
        const timingShift = this.uniformTimingShift(this.lines, lines);
        const timeValues = lines.map((line) => line.time).filter((t): t is number => t !== null);
        const lastTime = timeValues.length ? timeValues[timeValues.length - 1] : null;
        const hasNonZero = timeValues.some((t) => t > 0);
        const wasSynced = this.isSynced;
        const nextIsSynced = Boolean(timeValues.length && hasNonZero && (lastTime ?? 0) > 0);
        const canUpdateTimingInPlace =
            wasSynced &&
            nextIsSynced &&
            timingShift !== null &&
            this.lyricsRoot?.isConnected &&
            this.lineNodes.length === lines.length;
        this.stopLoop();
        this.isSynced = nextIsSynced;
        this.lines = lines;
        this.richLineLookup = rich ? createRichLineLookup(lines) : null;
        if (!rich) this.currentRichEntry = null;
        this.lastRichLayoutProgress = null;
        this.richActive.clear();
        this.manualLayouts.clear();
        DOM.container.classList.toggle(
            "lyrics-has-translation",
            lines.some(
                (line) => Boolean(line.translation?.trim()) && line.translation?.trim() !== "//",
            ),
        );
        this.dictionaryFurigana = [];
        this.renderedLyricsSignature = signature;
        this.dictionaryFuriganaRequestSignature = null;
        const timeline = buildLyricsTimeline(lines);
        this.timedLines = timeline.timedLines;
        this.interludes = timeline.interludes;
        this.activeInterlude = null;
        this.lastStatus = this.isSynced ? "synced" : "unsynced";
        this.diagnostics = {
            total: lines.length,
            timed: timeValues.length,
            translations: lines.filter((line) => Boolean(line.translation)).length,
            romanizations: lines.filter((line) => Boolean(line.romanization)).length,
            karaoke: lines.filter((line) => this.hasKaraokeText(line)).length,
        };
        this.setUnavailable(false);
        this.container?.classList.toggle("lyrics-unsynced", !this.isSynced);
        if (canUpdateTimingInPlace) {
            this.updateTimingInPlace(lines, timingShift);
            this.confirmDisplayedSelection();
            this.startLoop();
            return;
        }
        this.activeIndex = this.isSynced ? -1 : 0;
        this.renderLines();
        this.confirmDisplayedSelection();
        if (this.isSynced) this.startLoop();
    }

    private static uniformTimingShift(previous: LyricLine[], next: LyricLine[]) {
        if (previous.length !== next.length || !previous.length) return null;
        let shift: number | null = null;
        const compareTime = (before: number | null, after: number | null) => {
            if (before === null || after === null) return before === after;
            const difference = after - before;
            if (shift === null) shift = difference;
            return Math.abs(difference - shift) < 0.5;
        };
        for (let index = 0; index < previous.length; index += 1) {
            const before = previous[index];
            const after = next[index];
            if (
                JSON.stringify(before.presentation ? { ...before.presentation, end: 0 } : null) !==
                    JSON.stringify(after.presentation ? { ...after.presentation, end: 0 } : null) ||
                before.text !== after.text ||
                before.translation !== after.translation ||
                before.romanization !== after.romanization ||
                before.furigana !== after.furigana ||
                before.duration !== after.duration ||
                !compareTime(before.time, after.time)
            ) {
                return null;
            }
            const beforeBackgrounds = before.backgrounds ?? [];
            const afterBackgrounds = after.backgrounds ?? [];
            if (beforeBackgrounds.length !== afterBackgrounds.length) return null;
            if (beforeBackgrounds.length) {
                const backgroundShift = this.uniformTimingShift(
                    beforeBackgrounds,
                    afterBackgrounds,
                );
                if (
                    backgroundShift === null ||
                    (shift !== null && Math.abs(backgroundShift - shift) >= 0.5)
                )
                    return null;
                shift ??= backgroundShift;
            }
            const beforeWords = before.words ?? [];
            const afterWords = after.words ?? [];
            if (beforeWords.length !== afterWords.length) return null;
            for (let wordIndex = 0; wordIndex < beforeWords.length; wordIndex += 1) {
                const beforeWord = beforeWords[wordIndex];
                const afterWord = afterWords[wordIndex];
                if (
                    beforeWord.text !== afterWord.text ||
                    beforeWord.duration !== afterWord.duration ||
                    !compareTime(beforeWord.time, afterWord.time)
                ) {
                    return null;
                }
            }
        }
        return shift;
    }

    private static updateTimingInPlace(lines: LyricLine[], shift: number) {
        this.cancelKaraokeAnimations();
        this.lineNodes.forEach((node, index) => {
            node.dataset.time = `${lines[index].time ?? ""}`;
        });
        this.lineNodes.forEach((lineNode) => {
            lineNode
                .querySelectorAll<HTMLElement>(".rnp-lyrics-line-content > div")
                .forEach((block) => {
                    const template = this.wrappingTemplates.get(block);
                    if (template === undefined) return;
                    this.wrappingTemplates.set(
                        block,
                        template.replace(/\bdata-time="([^"]+)"/g, (attribute, value) => {
                            const time = Number(value);
                            return Number.isFinite(time)
                                ? `data-time="${time + shift}"`
                                : attribute;
                        }),
                    );
                });
            [
                ...Array.from(lineNode.querySelectorAll<HTMLElement>(".rnp-karaoke-word")),
                ...Array.from(
                    lineNode.querySelectorAll<HTMLElement>(".rnp-karaoke-ruby > rt[data-time]"),
                ),
            ].forEach((wordNode) => {
                const previousTime = Number(wordNode.dataset.time);
                if (Number.isFinite(previousTime)) {
                    wordNode.dataset.time = `${previousTime + shift}`;
                }
                wordNode.classList.remove("active", "finished", "glowing");
                wordNode.style.removeProperty("--karaoke-progress");
                wordNode.style.removeProperty("--karaoke-lift");
                wordNode.style.removeProperty("--karaoke-scale");
                wordNode.style.removeProperty("--karaoke-glow");
            });
        });
        this.buildKaraokeWordCache();
    }

    static toggleTranslation() {
        CFM.set("showLyricsTranslation", !CFM.get("showLyricsTranslation"));
        if (!this.lyricsRoot) return;
        const visible = Boolean(CFM.get("showLyricsTranslation"));
        this.lyricsRoot
            .querySelectorAll<HTMLElement>(".rnp-lyrics-line-translated")
            .forEach((node) => {
                node.hidden = !visible;
                if (visible) animateFeedback(node, [{ opacity: 0 }, { opacity: 1 }]);
            });
        this.measureHeights();
        this.applyTransforms();
        this.updateInterludeDots(this.getSynchronizedPlaybackProgress());
    }

    static updateTitleLanguage() {
        if (!DOM.title) return;
        const context = this.isCurrentTrack(Spicetify.Player.data?.item?.uri ?? "")
            ? detectTextLanguage(this.lines.map((line) => line.text).join("\n"))
            : "unknown";
        applyTextLanguage(DOM.title, context);
    }

    static renderLineContent(
        line: LyricLine,
        lineIndex: number,
        chineseConversion: LyricsChineseConversion,
        songLanguage: ReturnType<typeof detectTextLanguage>,
        songLanguageTag: string,
    ) {
        return renderLyricLineContent(line, {
            chineseConversion,
            translationConversion: this.getChineseConversion(),
            songLanguage,
            songLanguageTag,
            showKaraoke: Boolean(CFM.get("karaokeLyrics")),
            showFurigana: Boolean(CFM.get("showLyricsFurigana")),
            showRomanization: Boolean(CFM.get("showLyricsRomanization")),
            showTranslation: Boolean(CFM.get("showLyricsTranslation")),
            dictionaryFurigana: this.dictionaryFurigana[lineIndex],
        });
    }

    private static renderLines() {
        if (!this.container) return;
        this.resetLyricsInteraction(false);
        this.cancelKaraokeAnimations();
        // Keep karaoke nodes mounted so line changes only update compositor-friendly styles.
        // Replacing nearby line content during playback forces synchronous layout and stalls
        // the background animation as well.
        const chineseConversion = CFM.get("lyricsChineseConversion") as LyricsChineseConversion;
        const originalLyricsText = this.lines.map((line) => line.text).join("\n");
        const chinesePresentation = getChineseLyricsPresentation(
            originalLyricsText,
            chineseConversion,
        );
        const chineseScript = chinesePresentation.displayScript;
        const scriptClass = chineseScript ? ` rnp-lyrics-script-${chineseScript}` : "";
        const songLanguage = detectTextLanguage(originalLyricsText);
        const songLanguageTag = getTextLanguageTag(
            originalLyricsText,
            songLanguage,
            chinesePresentation.conversion,
        );
        const language = ` lang="${songLanguageTag}"`;
        this.updateTitleLanguage();
        const body = this.lines
            .map(
                (line, idx) =>
                    `<div class="rnp-lyrics-line${line.time !== null ? " rnp-lyrics-line-seekable" : ""}${line.presentation?.alignment === "right" ? " rnp-lyrics-right" : line.presentation?.alignment === "center" ? " rnp-lyrics-center" : ""}" data-index="${idx}" data-time="${line.time ?? ""}">
                        <div class="rnp-lyrics-line-content">
                            ${this.renderLineContent(line, idx, chinesePresentation.conversion, songLanguage, songLanguageTag)}
                        </div>
                        ${line.backgrounds?.length ? `<div class="rnp-rich-backgrounds" aria-hidden="true">${line.backgrounds.map((background) => `<div class="rnp-rich-background${background.presentation?.alignment === "right" ? " rnp-rich-background-right" : background.presentation?.alignment === "center" ? " rnp-rich-background-center" : ""}"><div class="rnp-lyrics-line-content">${this.renderLineContent(background, -1, chinesePresentation.conversion, songLanguage, songLanguageTag)}</div></div>`).join("")}</div>` : ""}
                    </div>`,
            )
            .join("");
        this.container.innerHTML = `
            <div class="lyrics-wrapper">
                <div class="rnp-lyrics${scriptClass}"${language}>
                    <div class="rnp-lyrics-interlude" aria-hidden="true">
                        <span></span><span></span><span></span>
                    </div>
                    ${body}
                </div>
            </div>`;
        this.lyricsRoot = this.container.querySelector(".rnp-lyrics") as HTMLElement;
        animateFeedback(this.lyricsRoot, [{ opacity: 0 }, { opacity: 1 }]);
        this.lineNodes = Array.from(
            this.container.querySelectorAll<HTMLElement>(".rnp-lyrics-line"),
        );
        this.lineContentNodes = this.lineNodes.map((node) =>
            node.querySelector<HTMLElement>(".rnp-lyrics-line-content"),
        );
        this.lineBackgroundNodes = this.lineNodes.map((node) =>
            node.querySelector<HTMLElement>(".rnp-rich-backgrounds"),
        );
        this.lineOutsideViewport = this.lineNodes.map(() => false);
        this.interludeNode = this.container.querySelector<HTMLElement>(".rnp-lyrics-interlude");
        this.interludeDotsVisible = false;
        this.interludeDotNodes = this.interludeNode
            ? Array.from(this.interludeNode.children).filter(
                  (node): node is HTMLElement => node instanceof HTMLElement,
              )
            : [];
        this.requestDictionaryFurigana(originalLyricsText);
        this.buildKaraokeWordCache();
        this.setupLyricsInteraction();
        if (!this.isSynced) {
            this.stopLoop();
            this.lineNodes.forEach((node, idx) => node.classList.toggle("active", idx === 0));
            this.refreshLayout();
            this.setupResizeObserver();
            return;
        }
        this.stabilizeLineWrapping();
        this.measureHeights();
        this.applyTransforms(true);
        this.updateInterludeDots(this.getSynchronizedPlaybackProgress());
        this.setupResizeObserver();
    }

    private static requestDictionaryFurigana(originalLyricsText: string) {
        if (this.lines.some((line) => line.presentation)) return;
        if (!CFM.get("showLyricsFurigana")) return;

        const allowOnline = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(originalLyricsText);
        const hasProvidedFurigana = this.lines.some(
            (line) => parseFuriganaMarkup(line.text, line.furigana).annotations.length,
        );
        // Pure Han text cannot be distinguished reliably from Chinese here. If another
        // provider already supplied a reading, it is safe to fill its gaps offline only.
        if (!allowOnline && !hasProvidedFurigana) return;

        const missingLines = this.lines
            .map((line, index) => ({
                index,
                text: line.text,
                parsed: parseFuriganaMarkup(line.text, line.furigana),
            }))
            .filter((line) => this.hasUnannotatedKanji(line.text, line.parsed.annotations));
        if (
            !missingLines.length ||
            this.dictionaryFuriganaRequestSignature === this.renderedLyricsSignature
        ) {
            return;
        }

        const signature = this.renderedLyricsSignature;
        this.dictionaryFuriganaRequestSignature = signature;
        const requestKey = `${Number(allowOnline)}\u001f${missingLines
            .map((line) => line.text)
            .join("\u001e")}`;
        let request = this.dictionaryFuriganaRequests.get(requestKey);
        const applyResults = (results: FuriganaRenderData[]) => {
            if (
                signature !== this.renderedLyricsSignature ||
                this.linesSignature(this.lines) !== signature ||
                !this.lyricsRoot?.isConnected
            ) {
                return;
            }
            const nextFurigana = this.lines.map<FuriganaRenderData | null>(() => null);
            missingLines.forEach((line, index) => {
                nextFurigana[line.index] = results[index] ?? null;
            });
            const changed = nextFurigana.some(
                (line, index) =>
                    !this.sameFuriganaRenderData(line, this.dictionaryFurigana[index] ?? null),
            );
            if (!changed) return;
            this.dictionaryFurigana = nextFurigana;
            if (this.dictionaryFurigana.some((line) => line?.annotations.length)) {
                this.renderLines();
            }
        };
        if (!request) {
            request = fetchDictionaryFurigana(
                missingLines.map((line) => line.text),
                { allowOnline, onOfflineResults: applyResults },
            );
            this.dictionaryFuriganaRequests.set(requestKey, request);
            void request.then(
                () => {
                    if (this.dictionaryFuriganaRequests.get(requestKey) === request) {
                        this.dictionaryFuriganaRequests.delete(requestKey);
                    }
                },
                () => {
                    if (this.dictionaryFuriganaRequests.get(requestKey) === request) {
                        this.dictionaryFuriganaRequests.delete(requestKey);
                    }
                },
            );
        }
        void request.then(applyResults).catch(() => undefined);
    }

    private static sameFuriganaRenderData(
        first: FuriganaRenderData | null,
        second: FuriganaRenderData | null,
    ) {
        if (first === second) return true;
        if (!first || !second || first.text !== second.text) return false;
        return (
            first.annotations.length === second.annotations.length &&
            first.annotations.every((annotation, index) => {
                const candidate = second.annotations[index];
                if (!candidate) return false;
                return (
                    annotation.start === candidate.start &&
                    annotation.end === candidate.end &&
                    annotation.reading === candidate.reading
                );
            })
        );
    }

    private static hasUnannotatedKanji(text: string, annotations: FuriganaAnnotation[]) {
        let offset = 0;
        for (const character of Array.from(text)) {
            if (
                /[\p{Script=Han}々〆ヶ]/u.test(character) &&
                !annotations.some(
                    (annotation) => annotation.start <= offset && offset < annotation.end,
                )
            ) {
                return true;
            }
            offset += character.length;
        }
        return false;
    }

    private static getChineseConversion(): LyricsChineseConversion {
        return CFM.get("lyricsChineseConversion") as LyricsChineseConversion;
    }

    private static startLoop() {
        this.stopLoop();
        const tick = () => {
            if (!this.container || !this.isSynced) return;
            const progress = this.getSynchronizedPlaybackProgress();
            this.updateActive(progress);
            if (Spicetify.Player.isPlaying()) {
                this.updateFrame = requestAnimationFrame(tick);
            } else {
                this.updateTimer = setTimeout(tick, 250);
            }
        };
        tick();
    }

    private static stopLoop() {
        if (this.updateTimer) clearTimeout(this.updateTimer);
        if (this.updateFrame !== null) cancelAnimationFrame(this.updateFrame);
        this.updateTimer = null;
        this.updateFrame = null;
        this.resetPlaybackClock();
    }

    private static resetPlaybackClock() {
        this.playbackClockProgress = null;
        this.lastRawPlaybackProgress = null;
        this.playbackClockDrift = 0;
    }

    private static getSynchronizedPlaybackProgress() {
        const rawProgress = Number(Spicetify.Player?.getProgress?.() ?? 0);
        if (!Number.isFinite(rawProgress)) return this.playbackClockProgress ?? 0;
        this.lastRawPlaybackProgress = rawProgress;
        this.playbackClockProgress = rawProgress;
        this.playbackClockDrift = 0;
        return rawProgress;
    }

    private static updateActive(progress: number) {
        if (!this.isSynced) return;
        if (!this.container || !this.lines.length) return;
        const rich = this.richLineLookup?.(progress);
        // A held line is still visible, but it is no longer singing. Let a real
        // interlude take over; short pauses continue to hold the completed line.
        const nextInterlude = rich?.singing ? null : findActiveInterlude(this.interludes, progress);
        const active = nextInterlude ? undefined : rich?.active;
        const nextIndex =
            active?.[0] ?? (nextInterlude ? -1 : findActiveLineIndex(this.timedLines, progress));
        const now = rich ? performance.now() : 0;
        const jumped =
            rich &&
            this.lastRichLayoutProgress !== null &&
            Math.abs(
                progress -
                    this.lastRichLayoutProgress -
                    (this.lastRichLayoutPlaying ? now - this.lastRichLayoutClock : 0),
            ) > 120;
        if (rich) {
            this.lastRichLayoutProgress = progress;
            this.lastRichLayoutClock = now;
            this.lastRichLayoutPlaying = Boolean(Spicetify.Player.isPlaying());
        }
        const activeChanged =
            rich &&
            ((active?.length ?? 0) !== this.richActive.size ||
                active?.some((index) => !this.richActive.has(index)));
        if (activeChanged) {
            this.richActive = new Set(active);
            this.manualLayouts.clear();
        }
        if (this.pendingRichEntry && nextIndex !== this.activeIndex) {
            this.applyRichEntry(this.pendingRichEntry);
            return;
        }

        if (
            !activeChanged &&
            !jumped &&
            nextIndex === this.activeIndex &&
            nextInterlude === this.activeInterlude
        ) {
            this.updateInterludeDots(progress);
            this.updateKaraokeProgress(progress);
            return;
        }

        const previousIndex = this.activeIndex;
        this.activeIndex = nextIndex;
        this.activeInterlude = nextInterlude;
        if (!rich && previousIndex !== nextIndex) this.resetKaraokeLine(previousIndex);
        if (this.manualScrollActive && !rich) {
            this.lineNodes.forEach((node, index) =>
                node.classList.toggle("active", index === this.activeIndex),
            );
        } else {
            this.applyTransforms(jumped);
        }
        this.updateInterludeDots(progress);
        this.updateKaraokeProgress(progress);
    }

    private static updateKaraokeProgress(progress: number) {
        if (this.richLineLookup) {
            this.updateRichKaraoke(progress);
            return;
        }
        if (this.activeIndex < 0 || !CFM.get("karaokeLyrics")) return;
        const words = this.karaokeWordsByLine[this.activeIndex];
        if (!words?.length) return;
        const isPlaying = Boolean(Spicetify.Player.isPlaying());
        const now = performance.now();
        const elapsed = this.lastKaraokeClockTime ? now - this.lastKaraokeClockTime : 0;
        const progressDelta =
            this.lastKaraokeProgress === null ? 0 : progress - this.lastKaraokeProgress;
        const expectedDelta = this.karaokeAnimationsPlaying ? elapsed : 0;
        const playbackJumped =
            this.lastKaraokeProgress !== null && Math.abs(progressDelta - expectedDelta) > 120;
        if (this.karaokeAnimationLine !== this.activeIndex) {
            this.scheduleKaraokeLine(progress, isPlaying);
        } else {
            this.syncKaraokeAnimationClock(progress, isPlaying, playbackJumped);
        }
        this.updateKaraokeWordClasses(words, progress);
        this.lastKaraokeProgress = progress;
        this.lastKaraokeClockTime = now;
    }

    private static updateRichKaraoke(progress: number) {
        if (!CFM.get("karaokeLyrics")) return;
        const playing = Boolean(Spicetify.Player.isPlaying());
        const now = performance.now();
        const jumped =
            this.lastKaraokeProgress !== null &&
            Math.abs(
                progress -
                    this.lastKaraokeProgress -
                    (this.karaokeAnimationsPlaying ? now - this.lastKaraokeClockTime : 0),
            ) > 120;
        for (const index of this.richAnimations) {
            if (!this.richActive.has(index)) {
                this.resetKaraokeLine(index);
                this.richAnimations.delete(index);
            }
        }
        for (const index of this.richActive) {
            const start = this.lines[index]?.time;
            if (start === null || start === undefined) continue;
            const fresh = !this.richAnimations.has(index);
            const words = this.karaokeWordsByLine[index] ?? [];
            if (fresh || jumped || playing !== this.karaokeAnimationsPlaying) {
                if (fresh) this.ensureKaraokePropertiesRegistered();
                const lineProgress = Math.max(0, progress - start);
                for (const word of words) {
                    word.animation ??= word.node.animate(this.buildKaraokeKeyframes(word), {
                        delay: Math.max(0, word.time - start),
                        duration: word.effectiveDuration + word.releaseDuration,
                        fill: "both",
                        easing: "linear",
                    });
                    word.animation.pause();
                    word.animation.currentTime = lineProgress;
                    if (playing) word.animation.play();
                }
                for (const ruby of this.karaokeFuriganaByLine[index] ?? []) {
                    ruby.animation ??= ruby.node.animate(this.buildFuriganaKeyframes(ruby), {
                        delay: Math.max(0, ruby.time - start),
                        duration: ruby.duration + ruby.releaseDuration,
                        fill: "both",
                        easing: "linear",
                    });
                    ruby.animation.pause();
                    ruby.animation.currentTime = lineProgress;
                    if (playing) ruby.animation.play();
                }
                this.richAnimations.add(index);
            }
            this.updateKaraokeWordClasses(words, progress);
        }
        this.lastKaraokeProgress = progress;
        this.lastKaraokeClockTime = now;
        this.karaokeAnimationsPlaying = playing;
    }

    private static loadInterludeTempo(trackUri: string) {
        if (this.interludeBpmTrackUri === trackUri) return;
        this.interludeBpmTrackUri = trackUri;
        this.interludeBpm = null;
        void getAudioAnalysis(trackUri).then((analysis) => {
            if (this.interludeBpmTrackUri !== trackUri || this.currentTrackUri !== trackUri) return;
            const tempo = analysis?.track.tempo ?? analysis?.sections[0]?.tempo;
            this.interludeBpm = typeof tempo === "number" && Number.isFinite(tempo) ? tempo : null;
        });
    }

    private static updateInterludeDots(progress: number) {
        if (!this.interludeNode) return;
        const interlude = this.activeInterlude;
        if (!interlude) {
            if (!this.interludeDotsVisible) return;
            this.interludeDotsVisible = false;
            this.interludeNode.style.opacity = "0";
            this.interludeNode.style.setProperty("--interlude-scale", "0");
            this.interludeDotNodes.forEach((node) => node.style.setProperty("opacity", "0"));
            return;
        }

        const duration = Math.max(1, interlude.end - interlude.start);
        const elapsed = Math.min(duration, Math.max(0, progress - interlude.start));
        const remaining = duration - elapsed;
        const reducedMotion =
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        let scale = 0.85;
        let globalOpacity = 1;

        if (elapsed < 500) {
            globalOpacity = 0;
        } else if (elapsed < 1000) {
            globalOpacity = (elapsed - 500) / 500;
        }
        if (remaining < 375) globalOpacity *= Math.max(0, remaining / 375);

        if (!reducedMotion) {
            const breatheDuration = getInterludeBreatheDuration(this.interludeBpm);
            scale *= Math.sin(1.5 * Math.PI - (elapsed / breatheDuration) * 2 * Math.PI) / 20 + 1;
            if (elapsed < 2000) scale *= 1 - 2 ** (-10 * (elapsed / 2000));
            if (remaining < 750) {
                const endProgress = (750 - remaining) / 750 / 2;
                const c1 = 1.70158;
                const c2 = c1 * 1.525;
                const eased =
                    endProgress < 0.5
                        ? ((2 * endProgress) ** 2 * ((c2 + 1) * 2 * endProgress - c2)) / 2
                        : ((2 * endProgress - 2) ** 2 * ((c2 + 1) * (endProgress * 2 - 2) + c2) +
                              2) /
                          2;
                scale *= Math.max(0, 1 - eased);
            }
        }

        const dotsDuration = Math.max(1, duration - 750);
        const dotOpacity = (offset: number) =>
            Math.max(0.25, Math.min(1, (((elapsed - offset) * 3) / dotsDuration) * 0.75));
        const opacities = [
            dotOpacity(0),
            dotOpacity(dotsDuration / 3),
            dotOpacity((dotsDuration / 3) * 2),
        ];

        if (!this.interludeDotsVisible) {
            this.interludeDotsVisible = true;
            this.interludeNode.style.opacity = "1";
        }
        this.interludeNode.style.setProperty("--interlude-scale", `${Math.max(0, scale)}`);
        this.interludeDotNodes.forEach((node, index) => {
            node.style.setProperty(
                "opacity",
                `${Math.max(0, Math.min(1, globalOpacity * (opacities[index] ?? 0.25)))}`,
            );
        });
    }

    private static buildKaraokeWordCache() {
        this.karaokeWordsByLine = this.lineNodes.map((lineNode, lineIndex) => {
            const currentLine = this.lines[lineIndex];
            const nextLine = this.lines[lineIndex + 1];
            const lineEndCandidates = [
                currentLine?.time !== null && currentLine?.duration
                    ? currentLine.time + currentLine.duration
                    : null,
                nextLine?.time ?? null,
            ].filter((time): time is number => Number.isFinite(time));
            const lineEnd = lineEndCandidates.length ? Math.min(...lineEndCandidates) : null;
            const nodes = Array.from(lineNode.querySelectorAll<HTMLElement>(".rnp-karaoke-word"));

            return nodes.flatMap((node, wordIndex) => {
                const time = Number(node.dataset.time);
                const duration = Number(node.dataset.duration);
                if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) {
                    return [];
                }
                const nextWordTime = Number(nodes[wordIndex + 1]?.dataset.time);
                const endCandidates = [
                    time + duration,
                    Number.isFinite(nextWordTime) ? nextWordTime : null,
                    wordIndex === nodes.length - 1 ? lineEnd : null,
                ].filter((end): end is number => Number.isFinite(end) && end > time);
                const effectiveEnd = currentLine?.presentation
                    ? time + duration
                    : endCandidates.length
                      ? Math.min(...endCandidates)
                      : time + duration;
                const effectiveDuration = Math.max(80, effectiveEnd - time);
                const peakGlow = Math.min(1, Math.ceil(effectiveDuration / 100) / 10);

                return [
                    {
                        node,
                        time,
                        effectiveEnd,
                        effectiveDuration,
                        peakGlow,
                        releaseDuration: Math.max(700, peakGlow * 1000),
                        animation: null,
                        visualState: 0,
                    },
                ];
            });
        });
        this.karaokeFuriganaByLine = this.lineNodes.map((lineNode) =>
            Array.from(
                lineNode.querySelectorAll<HTMLElement>(".rnp-karaoke-ruby > rt[data-time]"),
            ).flatMap((node) => {
                const time = Number(node.dataset.time);
                const duration = Number(node.dataset.duration);
                if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0)
                    return [];
                return [
                    {
                        node,
                        time,
                        duration,
                        releaseDuration: 420,
                        animation: null,
                    },
                ];
            }),
        );
    }

    private static resetKaraokeLine(lineIndex: number) {
        if (lineIndex < 0) return;
        this.karaokeWordsByLine[lineIndex]?.forEach((word) => {
            word.animation?.cancel();
            word.animation = null;
            word.node.classList.remove("active", "finished", "glowing");
            word.node.style.removeProperty("--karaoke-progress");
            word.node.style.removeProperty("--karaoke-lift");
            word.node.style.removeProperty("--karaoke-scale");
            word.node.style.removeProperty("--karaoke-glow");
            word.visualState = 0;
        });
        this.karaokeFuriganaByLine[lineIndex]?.forEach((furigana) => {
            furigana.animation?.cancel();
            furigana.animation = null;
            furigana.node.style.removeProperty("--furigana-lift");
            furigana.node.style.removeProperty("--furigana-scale");
            furigana.node.style.removeProperty("--furigana-opacity");
        });
        if (this.karaokeAnimationLine === lineIndex) {
            this.karaokeAnimationLine = -1;
            this.karaokeAnimationsPlaying = false;
        }
    }

    private static scheduleKaraokeLine(progress: number, isPlaying: boolean) {
        if (this.karaokeAnimationLine >= 0) {
            this.resetKaraokeLine(this.karaokeAnimationLine);
        }
        const words = this.karaokeWordsByLine[this.activeIndex];
        const lineTime = this.lines[this.activeIndex]?.time;
        if (!words?.length || lineTime === null || lineTime === undefined) return;

        this.ensureKaraokePropertiesRegistered();
        const lineProgress = Math.max(0, progress - lineTime);
        words.forEach((word) => {
            const delay = Math.max(0, word.time - lineTime);
            const animation = word.node.animate(this.buildKaraokeKeyframes(word), {
                delay,
                duration: word.effectiveDuration + word.releaseDuration,
                fill: "both",
                easing: "linear",
            });
            word.animation = animation;
            animation.pause();
            animation.currentTime = lineProgress;
            if (isPlaying) animation.play();
        });
        this.karaokeFuriganaByLine[this.activeIndex]?.forEach((furigana) => {
            const delay = Math.max(0, furigana.time - lineTime);
            const animation = furigana.node.animate(this.buildFuriganaKeyframes(furigana), {
                delay,
                duration: furigana.duration + furigana.releaseDuration,
                fill: "both",
                easing: "linear",
            });
            furigana.animation = animation;
            animation.pause();
            animation.currentTime = lineProgress;
            if (isPlaying) animation.play();
        });
        this.karaokeAnimationLine = this.activeIndex;
        this.karaokeAnimationsPlaying = isPlaying;
    }

    private static syncKaraokeAnimationClock(
        progress: number,
        isPlaying: boolean,
        forceResync: boolean,
    ) {
        const lineTime = this.lines[this.activeIndex]?.time;
        const words = this.karaokeWordsByLine[this.activeIndex];
        if (lineTime === null || lineTime === undefined || !words?.length) return;
        const expectedTime = Math.max(0, progress - lineTime);
        const shouldResync = forceResync || isPlaying !== this.karaokeAnimationsPlaying;
        if (!shouldResync) return;

        words.forEach((word) => {
            const animation = word.animation;
            if (!animation) return;
            animation.pause();
            animation.currentTime = expectedTime;
            if (isPlaying) animation.play();
        });
        this.karaokeFuriganaByLine[this.activeIndex]?.forEach((furigana) => {
            const animation = furigana.animation;
            if (!animation) return;
            animation.pause();
            animation.currentTime = expectedTime;
            if (isPlaying) animation.play();
        });
        this.karaokeAnimationsPlaying = isPlaying;
    }

    private static updateKaraokeWordClasses(words: KaraokeWordRenderState[], progress: number) {
        words.forEach((word) => {
            const active = progress >= word.time && progress < word.effectiveEnd;
            const finished = progress >= word.effectiveEnd;
            const releasing = finished && progress < word.effectiveEnd + word.releaseDuration;
            const visualState =
                (active ? 1 : 0) | (finished ? 2 : 0) | (active || releasing ? 4 : 0);
            const changed = word.visualState ^ visualState;
            if (!changed) return;
            if (changed & 1) word.node.classList.toggle("active", active);
            if (changed & 2) word.node.classList.toggle("finished", finished);
            if (changed & 4) word.node.classList.toggle("glowing", active || releasing);
            word.visualState = visualState;
        });
    }

    private static buildKaraokeKeyframes(word: KaraokeWordRenderState) {
        const totalDuration = word.effectiveDuration + word.releaseDuration;
        const activeOffset = word.effectiveDuration / totalDuration;
        const keyframes = Array.from({ length: 21 }, (_, index) => {
            const progress = index / 20;
            const eased = progress * progress * (3 - 2 * progress);
            const lift = 0.05 + (-0.07 - 0.05) * eased;
            const scale = 0.998 + (1.012 - 0.998) * eased;
            return {
                offset: progress * activeOffset,
                "--karaoke-progress": `${progress * 100}`,
                "--karaoke-lift": `${lift}em`,
                "--karaoke-scale": `${scale}`,
                "--karaoke-glow": `${word.peakGlow * progress}`,
            } as Keyframe;
        });
        for (let index = 1; index <= 10; index++) {
            const releaseProgress = index / 10;
            const eased = releaseProgress * releaseProgress * (3 - 2 * releaseProgress);
            keyframes.push({
                offset: activeOffset + (1 - activeOffset) * releaseProgress,
                "--karaoke-progress": "100",
                "--karaoke-lift": "-0.07em",
                "--karaoke-scale": "1.012",
                "--karaoke-glow": `${word.peakGlow * (1 - eased)}`,
            } as Keyframe);
        }
        return keyframes;
    }

    private static buildFuriganaKeyframes(furigana: KaraokeFuriganaRenderState) {
        const totalDuration = furigana.duration + furigana.releaseDuration;
        const activeOffset = furigana.duration / totalDuration;
        const keyframes = Array.from({ length: 13 }, (_, index) => {
            const progress = index / 12;
            const eased = progress * progress * (3 - 2 * progress);
            return {
                offset: progress * activeOffset,
                "--furigana-lift": `${0.08 + (-0.2 - 0.08) * eased}em`,
                "--furigana-scale": `${0.98 + 0.04 * eased}`,
                "--furigana-opacity": `${0.72 + 0.28 * progress}`,
            } as Keyframe;
        });
        keyframes.push({
            offset: 1,
            "--furigana-lift": "-0.12em",
            "--furigana-scale": "1",
            "--furigana-opacity": "0.88",
        } as Keyframe);
        return keyframes;
    }

    private static ensureKaraokePropertiesRegistered() {
        if (this.karaokePropertiesRegistered) return;
        const registerProperty = (
            CSS as typeof CSS & {
                registerProperty?: (definition: PropertyDefinition) => void;
            }
        ).registerProperty;
        if (!registerProperty) return;
        const definitions: PropertyDefinition[] = [
            { name: "--karaoke-progress", syntax: "<number>", inherits: true, initialValue: "0" },
            { name: "--karaoke-lift", syntax: "<length>", inherits: true, initialValue: "0em" },
            { name: "--karaoke-scale", syntax: "<number>", inherits: true, initialValue: "1" },
            { name: "--karaoke-glow", syntax: "<number>", inherits: true, initialValue: "0" },
            { name: "--furigana-lift", syntax: "<length>", inherits: false, initialValue: "0em" },
            { name: "--furigana-scale", syntax: "<number>", inherits: false, initialValue: "1" },
            {
                name: "--furigana-opacity",
                syntax: "<number>",
                inherits: false,
                initialValue: "0.8",
            },
        ];
        definitions.forEach((definition) => {
            try {
                registerProperty.call(CSS, definition);
            } catch {
                // The property may already be registered by a previous extension reload.
            }
        });
        this.karaokePropertiesRegistered = true;
    }

    private static cancelKaraokeAnimations() {
        for (const index of this.richAnimations) this.resetKaraokeLine(index);
        this.richAnimations.clear();
        const activeWords = this.karaokeWordsByLine[this.karaokeAnimationLine];
        activeWords?.forEach((word) => {
            word.animation?.cancel();
            word.animation = null;
        });
        this.karaokeFuriganaByLine[this.karaokeAnimationLine]?.forEach((furigana) => {
            furigana.animation?.cancel();
            furigana.animation = null;
        });
        this.karaokeAnimationLine = -1;
        this.karaokeAnimationsPlaying = false;
        this.lastKaraokeProgress = null;
        this.lastKaraokeClockTime = 0;
    }

    private static setupLyricsInteraction() {
        if (!this.lyricsRoot) return;
        const lyricsRoot = this.lyricsRoot;
        lyricsRoot.addEventListener("mouseenter", () => {
            this.lyricsPointerInside = true;
            this.beginLyricsInteraction(10_000);
        });
        lyricsRoot.addEventListener("mousemove", (event) => {
            if (!this.lyricsPointerInside) this.lyricsPointerInside = true;
            const currentHoveredLine = this.hoveredLine;
            const currentRect = currentHoveredLine?.getBoundingClientRect();
            const pointerStillOverCurrent = Boolean(
                currentRect &&
                    event.clientX >= currentRect.left &&
                    event.clientX <= currentRect.right &&
                    event.clientY >= currentRect.top &&
                    event.clientY <= currentRect.bottom,
            );
            const hoveredLine = pointerStillOverCurrent
                ? currentHoveredLine
                : (event.target as HTMLElement | null)?.closest<HTMLElement>(
                      ".rnp-lyrics-line-seekable",
                  );
            if (hoveredLine !== this.hoveredLine) {
                this.hoveredLine = hoveredLine;
                if (this.isSynced) this.applyTransforms();
            }
            this.beginLyricsInteraction(10_000);
        });
        lyricsRoot.addEventListener("mouseleave", () => {
            this.lyricsPointerInside = false;
            this.hoveredLine = null;
            if (this.isSynced) this.applyTransforms();
            this.scheduleLyricsInteractionReset(3_000);
        });
        lyricsRoot.addEventListener(
            "wheel",
            (event) => {
                if (!this.isSynced || !this.lineNodes.length) return;
                event.preventDefault();
                if (!this.manualScrollActive) {
                    const startPosition = Math.max(
                        this.activeInterlude?.anchorIndex ?? this.activeIndex,
                        0,
                    );
                    this.manualScrollTargetPosition = startPosition;
                    this.manualScrollRenderPosition = startPosition;
                }
                this.manualScrollActive = true;
                this.beginLyricsInteraction(10_000);
                if (event.deltaY === 0) return;
                const fontSize = this.getFontSize();
                const lineDistance = Math.max(64, Math.min(96, fontSize * 3.2));
                const deltaPixels =
                    event.deltaMode === 1
                        ? event.deltaY * fontSize
                        : event.deltaMode === 2
                          ? event.deltaY * (this.containerHeight || lyricsRoot.clientHeight)
                          : event.deltaY;
                this.manualScrollTargetPosition = Math.max(
                    0,
                    Math.min(
                        this.lines.length - 1,
                        this.manualScrollTargetPosition + deltaPixels / lineDistance,
                    ),
                );
                this.scheduleManualScrollRender();
            },
            { passive: false },
        );
        lyricsRoot.addEventListener("click", (event) => {
            const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
                ".rnp-lyrics-line-seekable",
            );
            if (!target || !lyricsRoot.contains(target)) return;
            const index = Number(target.dataset.index);
            const time = Number(target.dataset.time);
            if (!Number.isInteger(index) || !Number.isFinite(time) || time < 0) return;
            Spicetify.Player.seek(time);
            this.resetLyricsInteraction();
            this.updateActive(time);
        });
    }

    private static beginLyricsInteraction(resetAfterMs: number) {
        const wasInactive = !this.lyricsInteractionActive;
        this.lyricsInteractionActive = true;
        this.lyricsRoot?.classList.add("rnp-lyrics-interacting");
        this.scheduleLyricsInteractionReset(resetAfterMs);
        if (wasInactive && this.isSynced) this.applyTransforms();
    }

    private static scheduleLyricsInteractionReset(delayMs: number) {
        if (this.lyricsInteractionTimer) clearTimeout(this.lyricsInteractionTimer);
        this.lyricsInteractionTimer = setTimeout(() => {
            this.lyricsInteractionTimer = null;
            this.resetLyricsInteraction();
        }, delayMs);
    }

    private static scheduleManualScrollRender() {
        if (this.manualScrollFrame !== null) return;
        let previousTime = performance.now();
        const render = (timestamp: number) => {
            this.manualScrollFrame = null;
            if (!this.manualScrollActive || !this.lines.length) return;
            const distance = this.manualScrollTargetPosition - this.manualScrollRenderPosition;
            if (Math.abs(distance) < 0.002) {
                this.manualScrollRenderPosition = this.manualScrollTargetPosition;
                this.applyTransforms(false, true);
                return;
            }
            this.manualScrollRenderPosition += prefersReducedMotion()
                ? distance
                : distance * frameSmoothing(timestamp - previousTime);
            previousTime = timestamp;
            this.applyTransforms(false, true);
            this.manualScrollFrame = requestAnimationFrame(render);
        };
        this.manualScrollFrame = requestAnimationFrame(render);
    }

    private static resetLyricsInteraction(apply = true) {
        const wasManualScrollActive = this.manualScrollActive;
        if (this.lyricsInteractionTimer) clearTimeout(this.lyricsInteractionTimer);
        this.lyricsInteractionTimer = null;
        if (this.manualScrollFrame !== null) cancelAnimationFrame(this.manualScrollFrame);
        this.manualScrollFrame = null;
        this.lyricsInteractionActive = false;
        this.lyricsPointerInside = false;
        this.hoveredLine = null;
        this.manualScrollActive = false;
        this.manualScrollTargetPosition = -1;
        this.manualScrollRenderPosition = -1;
        this.manualLayouts.clear();
        this.manualLayoutReducedMotion = null;
        this.lyricsRoot?.classList.remove("rnp-lyrics-interacting");
        if (apply && this.isSynced) {
            this.applyTransforms(!wasManualScrollActive);
            this.updateInterludeDots(this.getSynchronizedPlaybackProgress());
        }
    }

    private static applyTransforms(skipAnimation = false, scrolling = false) {
        if (!this.isSynced) return;
        if (!this.lyricsRoot || !this.lineNodes.length) return;
        if (!this.lineHeights.length || this.lineHeights.length !== this.lineNodes.length) {
            this.measureHeights();
        }
        const rich = this.richLineLookup !== null;
        const reducedMotion = prefersReducedMotion();
        const manual = this.manualScrollActive;
        const emphasizePlayingVoices = rich && !manual;
        const scrollOnly = scrolling && manual && reducedMotion === this.manualLayoutReducedMotion;
        let fontSize = this.manualLayoutFontSize;
        if (!scrollOnly) {
            fontSize = this.getFontSize();
            this.lineNodes.forEach((node, idx) => {
                const active = rich ? this.richActive.has(idx) : idx === this.activeIndex;
                node.classList.toggle("active", active);
                const background = this.lineBackgroundNodes[idx];
                if (background) {
                    background.setAttribute("aria-hidden", `${!active}`);
                    background.style.transition = skipAnimation || reducedMotion ? "none" : "";
                }
                if (rich)
                    this.lineHeights[idx] =
                        (this.baseLineHeights[idx] || this.lineHeights[idx]) +
                        (active ? this.backgroundHeights[idx] || 0 : 0);
            });
            if (Math.abs(fontSize - this.lastMeasuredFontSize) > 0.5) {
                this.stabilizeLineWrapping();
                this.measureHeights();
            }
            if (fontSize !== this.manualLayoutFontSize) this.manualLayouts.clear();
        }
        this.manualLayoutReducedMotion = manual && !skipAnimation ? reducedMotion : null;
        const baseGap = this.LINE_GAP_PX * this.layoutScale;
        const containerHeight = this.containerHeight || 1;
        const centerY = containerHeight * 0.38;
        const baseIndent = Math.max(
            12 * this.layoutScale,
            Math.min(36 * this.layoutScale, fontSize * 0.8),
        );
        const interludeHeight = this.INTERLUDE_HEIGHT_PX * this.layoutScale;
        const interludeLineGap = baseGap * 1.5;

        const translateByOffset = (offset: number) =>
            Math.max(0, baseIndent - offset * 6 * this.layoutScale);
        const translateForLine = (index: number, offset: number) => {
            const rightSpace = this.lineRightSpaces[index];
            if (this.lines[index]?.presentation?.alignment === "center") return 0;
            if (this.lines[index]?.presentation?.alignment === "right")
                return translateByOffset(offset);
            return Math.min(translateByOffset(offset), rightSpace);
        };

        const buildTransforms = (layoutActiveIndex: number): LyricTransform[] => {
            const hasActive = layoutActiveIndex >= 0;
            const current = Math.max(
                0,
                Math.min(hasActive ? layoutActiveIndex : 0, this.lineNodes.length - 1),
            );
            const transforms: LyricTransform[] = new Array(this.lineNodes.length).fill(
                null as never,
            );
            const scaleByOffset = (offset: number) => Math.max(0.72, 1 - 0.12 * offset);
            const blurByOffset = (offset: number) => (manual ? 0 : Math.min(4.5, offset * 0.9));
            const opacityByOffset = (offset: number) =>
                manual ? 1 : Math.max(0.32, 1 - Math.max(0, offset - 1) * 0.22);
            const delayByOffset = (offset: number) => (manual ? 0 : Math.min(6, offset) * 45);

            if (this.activeInterlude && !manual) {
                const { anchorIndex, nextIndex } = this.activeInterlude;
                const getVisualHeight = (index: number, scale: number) =>
                    (this.lineHeights[index] || fontSize) * scale;
                const getVisualCenter = (index: number, transform: LyricTransform) =>
                    transform.top + (this.lineHeights[index] || fontSize) / 2;
                const placeLine = (index: number, center: number, offset: number) => {
                    const height = this.lineHeights[index] || fontSize;
                    transforms[index] = {
                        top: center - height / 2,
                        scale: scaleByOffset(offset),
                        blur: blurByOffset(offset),
                        opacity: opacityByOffset(offset),
                        delay: delayByOffset(offset),
                        translate: translateForLine(index, offset),
                    };
                };

                if (anchorIndex >= 0) {
                    const anchorScale = scaleByOffset(1);
                    const anchorHeight = getVisualHeight(anchorIndex, anchorScale);
                    placeLine(
                        anchorIndex,
                        centerY - interludeHeight / 2 - interludeLineGap - anchorHeight / 2,
                        1,
                    );
                    for (let i = anchorIndex - 1; i >= 0; i -= 1) {
                        const previous = transforms[i + 1];
                        const offset = anchorIndex - i + 1;
                        const scale = scaleByOffset(offset);
                        const previousCenter = getVisualCenter(i + 1, previous);
                        const previousHeight = getVisualHeight(i + 1, previous.scale);
                        const height = getVisualHeight(i, scale);
                        placeLine(
                            i,
                            previousCenter - previousHeight / 2 - baseGap - height / 2,
                            offset,
                        );
                    }
                }

                const nextScale = scaleByOffset(1);
                const nextHeight = getVisualHeight(nextIndex, nextScale);
                placeLine(
                    nextIndex,
                    centerY + interludeHeight / 2 + interludeLineGap + nextHeight / 2,
                    1,
                );
                for (let i = nextIndex + 1; i < this.lineNodes.length; i += 1) {
                    const previous = transforms[i - 1];
                    const offset = i - nextIndex + 1;
                    const previousCenter = getVisualCenter(i - 1, previous);
                    const previousHeight = getVisualHeight(i - 1, previous.scale);
                    const height = getVisualHeight(i, scaleByOffset(offset));
                    placeLine(
                        i,
                        previousCenter + previousHeight / 2 + baseGap + height / 2,
                        offset,
                    );
                }
                return transforms;
            }

            if (!hasActive) {
                const firstHeight = this.lineHeights[0] || fontSize * 1.1;
                const firstScale = scaleByOffset(1);
                let runningTop = centerY + (firstHeight * firstScale) / 2 + baseGap;
                for (let i = 0; i < this.lineNodes.length; i++) {
                    const offset = i + 1;
                    const scale = scaleByOffset(offset);
                    transforms[i] = {
                        top: runningTop,
                        scale,
                        blur: blurByOffset(offset),
                        opacity: opacityByOffset(offset),
                        delay: 0,
                        translate: translateForLine(i, offset),
                    };
                    const h = (this.lineHeights[i] || fontSize) * scale;
                    runningTop += h + baseGap;
                }
                return transforms;
            }

            transforms[current] = {
                top: centerY - this.lineHeights[current] / 2,
                scale: 1,
                blur: 0,
                opacity: 1,
                delay: 0,
                translate: translateForLine(current, 0),
            };

            for (let i = current - 1; i >= 0; i--) {
                const offset = emphasizePlayingVoices && this.richActive.has(i) ? 0 : current - i;
                const scale = scaleByOffset(offset);
                const height = this.lineHeights[i] * scale;
                transforms[i] = {
                    top: transforms[i + 1].top - height - baseGap,
                    scale,
                    blur: blurByOffset(offset),
                    opacity: opacityByOffset(offset),
                    delay: delayByOffset(offset),
                    translate: translateForLine(i, offset),
                };
            }

            for (let i = current + 1; i < this.lineNodes.length; i++) {
                const offset = emphasizePlayingVoices && this.richActive.has(i) ? 0 : i - current;
                const scale = scaleByOffset(offset);
                const height = this.lineHeights[i - 1] * transforms[i - 1].scale;
                transforms[i] = {
                    top: transforms[i - 1].top + height + baseGap,
                    scale,
                    blur: blurByOffset(offset),
                    opacity: opacityByOffset(offset),
                    delay: delayByOffset(offset),
                    translate: translateForLine(i, offset),
                };
            }
            let lastFocused = current;
            if (emphasizePlayingVoices) {
                for (const index of this.richActive) lastFocused = Math.max(lastFocused, index);
            }
            this.fitFocusedLyrics(transforms, current, lastFocused, containerHeight);
            return transforms;
        };

        let from: LyricTransform[];
        let to: LyricTransform[] | undefined;
        let fraction = 0;
        if (!manual) {
            from = buildTransforms(this.activeIndex);
        } else {
            const position = Math.max(
                0,
                Math.min(
                    this.lines.length - 1,
                    this.manualScrollRenderPosition >= 0
                        ? this.manualScrollRenderPosition
                        : Math.max(this.activeIndex, 0),
                ),
            );
            const lowerIndex = Math.floor(position);
            const upperIndex = Math.min(this.lines.length - 1, lowerIndex + 1);
            fraction = position - lowerIndex;
            // Keep the two layouts bracketing the scroll position, reusing the
            // shared endpoint when the position crosses into the next line.
            this.manualLayoutFontSize = fontSize;
            from = this.manualLayouts.get(lowerIndex) ?? buildTransforms(lowerIndex);
            to =
                upperIndex === lowerIndex
                    ? from
                    : (this.manualLayouts.get(upperIndex) ?? buildTransforms(upperIndex));
            this.manualLayouts.clear();
            this.manualLayouts.set(lowerIndex, from);
            this.manualLayouts.set(upperIndex, to);
        }

        const lerp = (start: number, end: number) => start + (end - start) * fraction;
        const interlude = this.activeInterlude;
        let extraGap = 0;
        if (interlude && this.interludeNode) {
            const { anchorIndex, nextIndex } = interlude;
            let interludeTop = centerY - interludeHeight / 2;
            if (to) {
                const nextTop = lerp(from[nextIndex].top, to[nextIndex].top);
                if (anchorIndex >= 0) {
                    const anchorTop = lerp(from[anchorIndex].top, to[anchorIndex].top);
                    const anchorScale = lerp(from[anchorIndex].scale, to[anchorIndex].scale);
                    const anchorBottom =
                        anchorTop + (this.lineHeights[anchorIndex] || fontSize) * anchorScale;
                    interludeTop = anchorBottom + interludeLineGap;
                    extraGap = Math.max(0, interludeTop + interludeHeight + interludeLineGap - nextTop);
                } else {
                    interludeTop = nextTop - interludeLineGap - interludeHeight;
                }
            }

            // Anchor the dots to the line's position when it becomes active.
            const alignment = this.lines[nextIndex]?.presentation?.alignment;
            const right = alignment === "right";
            const indent = translateForLine(nextIndex, 0);
            this.interludeNode.classList.toggle("rnp-lyrics-right", right);
            this.interludeNode.classList.toggle("rnp-lyrics-center", alignment === "center");
            this.interludeNode.style.setProperty("--interlude-height", `${interludeHeight}px`);
            this.interludeNode.style.transform = `translate3d(${right ? -indent : indent}px, ${interludeTop}px, 0) scale(var(--interlude-scale, 0))`;
        }

        const overscan = containerHeight * this.LINE_RENDER_OVERSCAN;
        const animateTransform = !skipAnimation && !reducedMotion && !manual;
        this.lineNodes.forEach((node, idx) => {
            const t = from[idx];
            if (!t) return;
            const end = to?.[idx];
            const scale = end ? lerp(t.scale, end.scale) : t.scale;
            let top = end ? lerp(t.top, end.top) : t.top;
            if (extraGap > 0 && idx >= (interlude?.nextIndex ?? 0)) top += extraGap;
            const visualTop = top + (this.baseLineHeights[idx] * (1 - scale)) / 2;
            const scaledHeight = (this.lineHeights[idx] || fontSize) * scale;
            const outsideViewport =
                visualTop + scaledHeight < -overscan || visualTop > containerHeight + overscan;
            const wasOutsideViewport = this.lineOutsideViewport[idx];
            if (outsideViewport !== wasOutsideViewport) {
                this.lineOutsideViewport[idx] = outsideViewport;
                node.classList.toggle("rnp-lyrics-line-outside", outsideViewport);
            }
            // Write the position when a line first leaves so pointer hit tests
            // cannot keep using its last visible rectangle.
            if (scrollOnly && outsideViewport && wasOutsideViewport) return;

            const translate = end ? lerp(t.translate, end.translate) : t.translate;
            const right = this.lines[idx]?.presentation?.alignment === "right";
            const transform = `translate3d(${right ? -translate : translate}px, ${top}px, 0) scale(${scale})`;
            if (scrollOnly) {
                node.style.transform = transform;
                return;
            }
            const enteredViewport = wasOutsideViewport && !outsideViewport;
            const duration = animateTransform && !enteredViewport ? MOTION.lyric : 0;
            node.style.setProperty("--lyrics-line-transform-duration", `${duration}ms`);
            node.style.setProperty(
                "--lyrics-line-transform-delay",
                `${animateTransform ? t.delay : 0}ms`,
            );
            const isHovered = this.lyricsInteractionActive && node === this.hoveredLine;
            node.style.transformOrigin = right
                ? "right center"
                : this.lines[idx]?.presentation?.alignment === "center"
                  ? "center center"
                  : "left center";
            node.style.transform = transform;
            node.style.opacity = `${t.opacity}`;
            node.style.filter =
                t.blur && !this.lyricsInteractionActive ? `blur(${t.blur}px)` : "none";
            const contentNode = this.lineContentNodes[idx];
            if (contentNode) {
                contentNode.style.scale = isHovered ? "1.02" : "1";
                contentNode.style.transformOrigin = "center center";
            }
        });
    }

    private static fitFocusedLyrics(
        transforms: LyricTransform[],
        first: number,
        last: number,
        containerHeight: number,
    ) {
        if (containerHeight <= 1) return;
        const fade = containerHeight * this.VIEWPORT_FADE_FRACTION;
        const inkPadding = Math.min(24 * this.layoutScale, containerHeight * 0.05);
        const inset = fade + inkPadding;
        const visualTop = (transform: LyricTransform, index: number) =>
            transform.top + (this.baseLineHeights[index] * (1 - transform.scale)) / 2;
        const firstTop = visualTop(transforms[first], first);
        const lastTransform = transforms[last];
        const height =
            visualTop(lastTransform, last) + this.lineHeights[last] * lastTransform.scale - firstTop;
        const readableHeight = containerHeight - 2 * inset;
        const fit = height > readableHeight ? readableHeight / height : 1;
        const top = Math.max(inset, Math.min(firstTop, containerHeight - inset - height * fit));
        if (top === firstTop && fit === 1) return;

        // Keep the whole focused line or duet in the opaque part of the
        // viewport. The existing transforms still control entry and exit.
        transforms.forEach((transform, index) => {
            const fittedTop = top + (visualTop(transform, index) - firstTop) * fit;
            transform.scale *= fit;
            transform.top = fittedTop - (this.baseLineHeights[index] * (1 - transform.scale)) / 2;
        });
    }

    // The panel slides from its left edge. Compensate for the simultaneous
    // width change at the other anchors without disturbing playback transforms.
    private static columnAnchors = new Map<HTMLElement, number>();

    static prepareColumnTransition() {
        this.columnAnchors.clear();
        if (!this.isSynced || !this.lyricsRoot || prefersReducedMotion()) return;
        this.lyricsRoot
            .querySelectorAll<HTMLElement>(
                ":is(.rnp-lyrics-right, .rnp-lyrics-center):not(.rnp-lyrics-line-outside)",
            )
            .forEach((node) => this.columnAnchors.set(node, node.offsetWidth));
    }

    private static stabilizeLineWrapping() {
        const root = this.lyricsRoot;
        if (!root || !root.clientWidth) return;
        const artwork = DOM.container.querySelector<HTMLElement>("#fullscape-art");
        if (
            artwork &&
            this.container &&
            !DOM.container.classList.contains("vertical-mode") &&
            !DOM.container.classList.contains("side-view-split")
        ) {
            // The player and lyrics share symmetric stage insets. offsetLeft excludes
            // that inset and stays stable during pause and cover animations.
            const edge = this.container.clientWidth - artwork.offsetLeft;
            root.style.setProperty("--lyrics-duet-edge", `${edge}px`);
        } else {
            root.style.removeProperty("--lyrics-duet-edge");
        }
        this.cancelKaraokeAnimations();
        this.lineNodes.forEach((node) => {
            const blocks = Array.from(
                node.querySelectorAll<HTMLElement>(".rnp-lyrics-line-content > div"),
            );
            const clone = node.cloneNode(true) as HTMLElement;
            clone.classList.remove("rnp-lyrics-line-outside");
            clone.classList.add("active", "rnp-lyrics-measuring");
            clone.style.cssText = `position:absolute;left:${node.offsetLeft}px;top:0;width:${node.offsetWidth}px;max-width:none;visibility:hidden;pointer-events:none`;
            const measuredBlocks = Array.from(
                clone.querySelectorAll<HTMLElement>(".rnp-lyrics-line-content > div"),
            );
            blocks.forEach((block, index) => {
                if (!this.wrappingTemplates.has(block)) {
                    this.wrappingTemplates.set(block, block.innerHTML);
                }
                measuredBlocks[index].innerHTML = this.wrappingTemplates.get(block) ?? "";
                // Measure translations even when hidden so toggling them retains
                // the mounted karaoke nodes and their animation state.
                measuredBlocks[index].hidden = false;
            });
            root.append(clone);
            try {
                blocks.forEach((block, index) => {
                    freezeMeasuredLyricRows(measuredBlocks[index], block);
                });
            } finally {
                clone.remove();
            }
        });
        this.buildKaraokeWordCache();
    }

    private static measureHeights() {
        const lyricsRoot = this.lyricsRoot;
        if (!lyricsRoot) return;
        this.manualLayouts.clear();
        this.manualLayoutReducedMotion = null;
        this.lineHeights = this.lineNodes.map(
            (node) => node.offsetHeight || node.scrollHeight || 0,
        );
        this.baseLineHeights = [...this.lineHeights];
        // Background vocals reserve their layout height independently of overflowing ink.
        this.backgroundHeights = this.lineBackgroundNodes.map((node) => node?.offsetHeight ?? 0);
        const clientWidth = lyricsRoot.clientWidth;
        this.lineRightSpaces = this.lineNodes.map((node) =>
            Math.max(0, clientWidth - node.offsetLeft - node.offsetWidth),
        );
        this.containerHeight = lyricsRoot.clientHeight;
        this.layoutScale =
            Number(getComputedStyle(lyricsRoot).getPropertyValue("--fullscape-content-scale")) || 1;
        this.lastMeasuredFontSize = this.getFontSize();
    }

    static refreshLayout() {
        if (!this.lyricsRoot) return;
        if (!this.isSynced) {
            this.lyricsRoot
                .querySelectorAll<HTMLElement>(".rnp-lyrics-line-content > div:has(.rnp-furigana-ruby)")
                .forEach(wrapOversizedLyricReadings);
            return;
        }
        this.stabilizeLineWrapping();
        this.measureHeights();
        this.applyTransforms(true);
        this.columnAnchors.forEach((width, node) => {
            const anchor = node.classList.contains("rnp-lyrics-center") ? 0.5 : 1;
            const delta = (width - node.offsetWidth) * anchor;
            if (delta && node.isConnected) {
                node.animate([{ translate: `${delta}px` }, { translate: "0px" }], {
                    duration: MOTION.layout,
                    easing: MOTION.ease,
                });
            }
        });
        this.columnAnchors.clear();
    }

    private static setupResizeObserver() {
        if (!this.lyricsRoot || typeof ResizeObserver === "undefined") return;
        this.stopResizeObserver();
        this.resizeObserver = new ResizeObserver(() => {
            if (this.manualScrollActive) this.resetLyricsInteraction(false);
            this.refreshLayout();
        });
        this.resizeObserver.observe(this.lyricsRoot);
        const artwork = DOM.container.querySelector<HTMLElement>("#fullscape-art");
        if (artwork) this.resizeObserver.observe(artwork);
        const root = this.lyricsRoot;
        void document.fonts?.ready.then(() => {
            if (this.lyricsRoot !== root || !root.isConnected) return;
            this.refreshLayout();
        });
    }

    private static stopResizeObserver() {
        this.columnAnchors.clear();
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
    }

    private static getFontSize() {
        if (!this.container) return 24;
        const val = window.getComputedStyle(this.container).getPropertyValue("font-size");
        const parsed = Number.parseFloat(val);
        return Number.isFinite(parsed) ? parsed : 24;
    }

    private static normalizeLines(raw: unknown): LyricLine[] {
        if (!raw || !Array.isArray(raw)) return [];
        return raw
            .map((line) => {
                const text = `${line?.words ?? line?.text ?? line?.lyrics ?? ""}`.trim();
                if (!text) return null;
                const timeValue =
                    line?.startTimeMs ??
                    line?.startTime ??
                    line?.time ??
                    line?.t ??
                    line?.offset ??
                    null;
                const parsed =
                    typeof timeValue === "string"
                        ? Number.parseInt(timeValue, 10)
                        : typeof timeValue === "number"
                          ? timeValue
                          : null;
                return {
                    text,
                    time: typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null,
                };
            })
            .filter(Boolean) as LyricLine[];
    }

    private static resetDiagnostics() {
        this.diagnostics = {
            total: 0,
            timed: 0,
            translations: 0,
            romanizations: 0,
            karaoke: 0,
        };
    }

    private static displayedProviderDiagnostics(): ThirdPartyLyricsDebug {
        const entry = this.currentRichEntry;
        if (!entry || !this.lines.some((line) => line.presentation))
            return getThirdPartyLyricsDebug();
        const metadata = entry.metadata;
        const spotify = getCachedLyricsFullEntry(entry.trackUri, "spotify")?.lines ?? [];
        return {
            enabled: true,
            status: "matched",
            reason:
                getEffectiveCacheSource(entry) === "manual"
                    ? "Apple Music：使用手动选择的歌词"
                    : "Apple Music：已通过当前歌曲匹配校验，由 Shiori 提供",
            track: {
                title: metadata?.title ?? this.getCurrentTrack(entry.trackUri).title,
                artists: metadata?.artist ?? this.getCurrentTrack(entry.trackUri).artists,
                album: metadata?.album ?? this.getCurrentTrack(entry.trackUri).album,
                duration: this.getCurrentTrack(entry.trackUri).duration,
            },
            spotifyFirst: spotify[0] ?? null,
            spotifyPreview: spotify.slice(0, 5),
            matchedSong: `Apple Music：${metadata?.title ?? this.getCurrentTrack(entry.trackUri).title} - ${metadata?.artist ?? this.getCurrentTrack(entry.trackUri).artists}`,
            matchedFirst: this.lines[0] ?? null,
            merged: {
                translation: this.diagnostics.translations,
                romanization: this.diagnostics.romanizations,
                furigana: this.lines.filter((line) => richRuby(line).annotations.length).length,
                karaoke: this.diagnostics.karaoke,
            },
            candidates: [],
        };
    }

    static getDiagnostics() {
        return {
            status: this.lastStatus,
            playback: {
                rawProgress: this.lastRawPlaybackProgress,
                synchronizedProgress: this.playbackClockProgress,
                driftMilliseconds: this.playbackClockDrift,
            },
            lines: { ...this.diagnostics },
            rendered: this.lines.map((line) => ({
                ...line,
                words: line.words?.map((word) => ({ ...word })),
            })),
            sourceFamily: this.currentRichEntry ? "apple-music" : "standard",
            thirdParty: this.displayedProviderDiagnostics(),
        };
    }
}
