import assert from "node:assert/strict";
import { test, after, beforeEach } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
const dir = await mkdtemp(join(tmpdir(), "fullscape-gallery-"));
await build({
    stdin: {
        contents:
            'export {Queue} from "./src/ui/components/Queue/Queue"; export {DOM} from "./src/ui/elements"; export {QueueAdapter} from "./src/services/queue-adapter";',
        resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    outfile: join(dir, "queue.mjs"),
    loader: { ".scss": "text" },
    logLevel: "silent",
});
globalThis.Image = class {};
globalThis.Spicetify = {
    SVGIcons: {},
    Player: { data: { item: { uri: "old" } } },
    showNotification: () => {},
};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const { Queue, DOM, QueueAdapter } = await import(pathToFileURL(join(dir, "queue.mjs")));
const originalCanReorder = QueueAdapter.canReorder.bind(QueueAdapter);
const originalReorder = QueueAdapter.reorder.bind(QueueAdapter);
class Node {
    children = [];
    style = {
        getPropertyValue(name) {
            return this[name] || "";
        },
        setProperty(name, value) {
            this[name] = value;
        },
        removeProperty(name) {
            delete this[name];
        },
    };
    dataset = {};
    attributes = {};
    className = "";
    textContent = "";
    isConnected = true;
    scrollTop = 0;
    scrollHeight = 0;
    clientWidth = 656;
    rect = { left: 800, top: 140, width: 160, height: 160, bottom: 300 };
    classList = {
        contains: (c) => this.className.split(" ").includes(c),
        add: (c) => {
            this.className += " " + c;
        },
        remove: (c) => {
            this.className = this.className
                .split(" ")
                .filter((x) => x !== c)
                .join(" ");
        },
    };
    append(...nodes) {
        for (const node of nodes) {
            if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node);
            node.parent = this;
            this.children.push(node);
        }
    }
    replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
    }
    setAttribute(k, v) {
        this.attributes[k] = v;
    }
    removeAttribute(k) {
        delete this.attributes[k];
    }
    getBoundingClientRect() {
        if (this.className === "queue-wall") return { ...this.rect, width: this.layoutWidth ?? 640 };
        if (this.tag === "h2") return { ...this.rect, height: this.offsetHeight ?? 40 };
        return this.rect;
    }
    querySelectorAll(selector) {
        const selectors = selector.split(",").map((part) => part.trim());
        const match = (n) =>
            selectors.some((candidate) =>
                candidate === "img"
                    ? n.tag === "img"
                    : candidate[0] === "."
                      ? n.classList.contains(candidate.slice(1))
                      : false,
            );
        return this.children.flatMap((n) => [
            ...(match(n) ? [n] : []),
            ...n.querySelectorAll(selector),
        ]);
    }
    querySelector(s) {
        return this.querySelectorAll(s)[0] || null;
    }
    remove() {
        if (this.parent) this.parent.children = this.parent.children.filter((n) => n !== this);
        this.isConnected = false;
    }
    focus() {}
    animate(frames, options) {
        this.frames = frames;
        this.options = options;
        let resolve, reject;
        const finished = new Promise((a, b) => {
            resolve = a;
            reject = b;
        });
        this.anim = {
            finished,
            cancelled: false,
            cancel() {
                this.cancelled = true;
                reject(new Error("cancelled"));
            },
            finish: resolve,
        };
        return this.anim;
    }
}
let notifications, reduced, onQueueResize;
const entry = (id) => ({
    uid: id,
    uri: id,
    title: "Song " + id,
    artists: ["Artist"],
    imageUrl: id + ".png",
    isCurrent: false,
    hasSpotifyUid: true,
});
beforeEach(() => {
    Queue.teardown();
    QueueAdapter.canReorder = originalCanReorder;
    QueueAdapter.reorder = originalReorder;
    notifications = [];
    reduced = false;
    globalThis.document = {
        activeElement: null,
        createElement: (tag) => Object.assign(new Node(), { tag }),
    };
    globalThis.window = { matchMedia: () => ({ matches: reduced }) };
    globalThis.ResizeObserver = class {
        constructor(callback) { onQueueResize = callback; }
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    globalThis.getComputedStyle = () => ({ backgroundImage: "url(old.png)" });
    Spicetify.showNotification = (text) => notifications.push(text);
    Spicetify.Player.data.item.uri = "old";
    DOM.container = new Node();
    DOM.container.className = "side-view-queue";
    DOM.cover = new Node();
    DOM.cover.rect = { left: 120, top: 100, width: 400, height: 400, bottom: 500 };
    DOM.queue = new Node();
    DOM.queue.rect = { left: 700, top: 50, width: 600, height: 600, bottom: 650 };
    DOM.container.append(DOM.queue, DOM.cover);
    QueueAdapter.read = () => ({
        next: [entry("a")],
        later: [entry("b")],
    });
    Queue.attach(DOM.queue);
});
after(async () => {
    Queue.teardown();
    await rm(dir, { recursive: true, force: true });
});
test("gallery excludes the playing song and keeps the Up Next and Queue anchors", () => {
    assert.deepEqual(
        DOM.queue.children.map((n) => n.className),
        ["queue-gallery"],
    );
    assert.deepEqual(
        DOM.queue
            .querySelector(".queue-wall")
            .children.slice(0, 2)
            .map((n) => n.textContent),
        ["Up Next", "Queue"],
    );
    assert.deepEqual(
        DOM.queue.querySelectorAll(".queue-tile").map((n) => n.dataset.uri),
        ["a", "b"],
    );
});
test("responsive artwork positions follow playback order without mutating Spotify's queue", async () => {
    const originalOrder = "abcdefghijk".split("").map(entry);
    let reorderCalls = 0;
    QueueAdapter.read = () => ({ next: originalOrder.slice(0, 3), later: originalOrder.slice(3) });
    QueueAdapter.canReorder = () => true;
    QueueAdapter.reorder = async () => { reorderCalls++; return { ok: true }; };
    Queue.attach(DOM.queue);

    const position = (tile) => [parseFloat(tile.style.left), parseFloat(tile.style.top)];
    const ids = () => DOM.queue.querySelectorAll(".queue-tile").map((tile) => tile.dataset.uid);
    const byId = (id) => DOM.queue.querySelectorAll(".queue-tile").find((tile) => tile.dataset.uid === id);
    // The first two right-hand rows must contain the next four consecutive tracks.
    assert.equal(position(byId("b"))[0], position(byId("d"))[0]);
    assert.equal(position(byId("c"))[0], position(byId("e"))[0]);
    assert.ok(position(byId("d"))[1] > position(byId("b"))[1]);
    assert.ok(position(byId("e"))[1] > position(byId("c"))[1]);
    assert.equal(position(byId("f"))[0], 0);
    assert.ok(
        position(byId("d"))[1] + parseFloat(byId("d").style.width) <=
            position(byId("a"))[1] + parseFloat(byId("a").style.width),
    );
    assert.deepEqual(
        ids(),
        originalOrder.map((track) => track.uid),
    );

    const lanes = () => {
        const groups = new Map();
        for (const tile of DOM.queue.querySelectorAll(".queue-tile")) {
            const [x] = position(tile);
            if (!groups.has(x)) groups.set(x, []);
            groups.get(x).push(tile);
        }
        return [...groups.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, tiles]) =>
                tiles
                    .sort((a, b) => position(a)[1] - position(b)[1])
                    .map((tile) => tile.dataset.uid),
            );
    };
    DOM.queue.querySelector(".queue-wall").layoutWidth = 1100;
    Queue.layoutGallery();
    assert.deepEqual(lanes(), [
        ["a"],
        ["b", "g"],
        ["c", "h"],
        ["d", "i"],
        ["e", "j"],
        ["f", "k"],
    ]);

    DOM.queue.querySelector(".queue-wall").layoutWidth = 560;
    Queue.layoutGallery();
    assert.deepEqual(lanes(), [
        ["a", "d", "g", "j"],
        ["e", "h", "k"],
        ["b", "c", "f", "i"],
    ]);

    DOM.queue.querySelector(".queue-wall").layoutWidth = 300;
    DOM.queue.querySelector(".queue-lead-copy").scrollHeight = 32;
    const heading = DOM.queue.querySelector(".queue-heading");
    DOM.queue.querySelector(".queue-up-next-label").offsetHeight = 18;
    Queue.layoutGallery();
    assert.equal(position(byId("b"))[0], 0);
    assert.equal(position(byId("d"))[0], position(byId("b"))[0]);
    assert.equal(position(byId("b"))[1], parseFloat(heading.style.top));
    const headingGap = position(byId("a"))[1] - 18;
    const captionGap = parseFloat(DOM.queue.querySelector(".queue-wall").style["--queue-caption-gap"]);
    assert.ok(Math.abs(position(byId("c"))[1] - parseFloat(heading.style.top) - 18 - headingGap) < 0.01);
    assert.equal(parseFloat(heading.style.top), position(byId("a"))[1] + 300 + captionGap + 32 + headingGap);
    assert.deepEqual(
        ids(),
        originalOrder.map((track) => track.uid),
    );
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(reorderCalls, 0);
});
test("queue updates retain unchanged card nodes instead of reloading every cover", () => {
    QueueAdapter.read = () => ({
        next: [entry("a"), entry("b"), entry("c")],
        later: [],
    });
    Queue.update(true);
    const retained = DOM.queue.querySelectorAll(".queue-tile").slice(1);
    QueueAdapter.read = () => ({
        next: [entry("x"), entry("b"), entry("c")],
        later: [],
    });
    Queue.update(true);
    const updated = DOM.queue.querySelectorAll(".queue-tile");
    assert.equal(updated[1], retained[0]);
    assert.equal(updated[2], retained[1]);
});
test("the next card is promoted in place and stops scrolling its caption", () => {
    const promoted = DOM.queue.querySelectorAll(".queue-tile")[1];
    let captionCancelled = false;
    Queue.tileOverflowAnimations.set(promoted, [{ cancel: () => { captionCancelled = true; } }]);
    QueueAdapter.read = () => ({
        next: [entry("b"), entry("c")],
        later: [],
    });
    Queue.update(true);
    const tiles = DOM.queue.querySelectorAll(".queue-tile");
    assert.equal(tiles[0], promoted);
    assert.equal(tiles[0].classList.contains("queue-tile-lead"), true);
    assert.equal(captionCancelled, true);
    assert.equal(
        tiles[0].querySelector(".queue-lead-copy").parent,
        tiles[0].querySelector(".queue-motion-layer"),
    );
});
test("hover scrolls only clipped queue text and updates its reach when the queue resizes", () => {
    const tile = DOM.queue.querySelectorAll(".queue-tile")[1];
    const titleViewport = tile.querySelector(".queue-track-title-viewport");
    const artistViewport = tile.querySelector(".queue-track-artist-viewport");
    const title = tile.querySelector(".queue-track-title");
    const artist = tile.querySelector(".queue-track-artist");
    titleViewport.firstElementChild = title;
    artistViewport.firstElementChild = artist;
    titleViewport.clientWidth = artistViewport.clientWidth = 100;
    titleViewport.scrollWidth = 220;
    artistViewport.scrollWidth = 100;
    title.scrollWidth = 220;
    artist.scrollWidth = 80;
    title.style.removeProperty = artist.style.removeProperty = () => {};
    let hovered = true;
    tile.matches = () => hovered;
    const queryAll = DOM.queue.querySelectorAll.bind(DOM.queue);
    DOM.queue.querySelectorAll = (selector) => {
        if (selector !== ".queue-tile:is(:hover, :focus-visible)") return queryAll(selector);
        return hovered ? [tile] : [];
    };
    let animation, calls = 0, cancels = 0;
    title.animate = (frames, options) => {
        calls++;
        animation = {
            currentTime: 0,
            cancel: () => {
                cancels++;
            },
            frames,
            options,
        };
        return animation;
    };
    const originalFrame = globalThis.requestAnimationFrame;
    const frames = [];
    globalThis.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
    try {
        tile.onpointerenter();
        frames.shift()();
        assert.equal(calls, 1);
        assert.equal(animation.currentTime, 3000);
        assert.equal(animation.options.iterations, Infinity);
        assert.equal(animation.frames[2].transform, "translateX(-125px)");

        DOM.queue.querySelector(".queue-wall").layoutWidth = 484;
        titleViewport.clientWidth = 80;
        titleViewport.scrollWidth = 228;
        onQueueResize();
        assert.equal(cancels, 1);
        frames.shift()();
        assert.equal(calls, 2);
        assert.equal(animation.frames[2].transform, "translateX(-153px)");

        hovered = false;
        tile.onpointerleave();
        assert.equal(cancels, 2);
        titleViewport.scrollWidth = title.scrollWidth = 80;
        hovered = true;
        tile.onpointerenter();
        frames.shift()();
        assert.equal(calls, 2, "a title that fits must stay still");
        titleViewport.scrollWidth = title.scrollWidth = 220;
        tile.onpointerenter();
        hovered = false;
        frames.shift()();
        assert.equal(calls, 2, "leaving before measurement must not start scrolling");
    } finally {
        if (originalFrame) globalThis.requestAnimationFrame = originalFrame;
        else delete globalThis.requestAnimationFrame;
    }
});
test("failed playback never starts a cover handoff", async () => {
    QueueAdapter.play = async () => ({ ok: false });
    const tile = DOM.queue.querySelector(".queue-tile");
    tile.onclick();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(tile.classList.contains("is-selected"), false);
    assert.equal(notifications.length, 1);
    assert.equal(DOM.container.querySelectorAll(".queue-artwork-flight").length, 0);
});
test("confirmed track uses tile geometry and restores cover when cancelled", () => {
    Spicetify.Player.data.item.uri = "a";
    Queue.captureIncoming();
    Queue.landIncoming();
    const overlays = DOM.container.querySelectorAll(".queue-artwork-flight");
    assert.equal(overlays.length, 2);
    assert.equal(overlays[1].style.left, "800px");
    assert.match(overlays[1].frames[1].transform, /translate3d\(-680px,-40px,0\) scale\(2.5,2.5\)/);
    assert.equal(DOM.cover.classList.contains("queue-artwork-landing"), true);
    Queue.cancelHandoff();
    assert.equal(DOM.container.querySelectorAll(".queue-artwork-flight").length, 0);
    assert.equal(DOM.cover.classList.contains("queue-artwork-landing"), false);
});
test("rapid track change removes the prior flight before handing off the next cover", () => {
    Spicetify.Player.data.item.uri = "a";
    Queue.captureIncoming();
    Queue.landIncoming();
    Spicetify.Player.data.item.uri = "b";
    Queue.captureIncoming();
    Queue.landIncoming();
    assert.equal(DOM.container.querySelectorAll(".queue-artwork-flight").length, 2);
    assert.equal(DOM.container.querySelectorAll(".queue-artwork-flight")[1].src, "b.png");
});
test("reduced motion and a stale artwork load do not leave overlays", () => {
    reduced = true;
    Spicetify.Player.data.item.uri = "a";
    Queue.captureIncoming();
    Queue.landIncoming();
    assert.equal(DOM.container.querySelectorAll(".queue-artwork-flight").length, 0);
    reduced = false;
    Queue.captureIncoming();
    Spicetify.Player.data.item.uri = "b";
    Queue.landIncoming();
    assert.equal(DOM.container.querySelectorAll(".queue-artwork-flight").length, 0);
});

test("queue teardown cancels an in-flight layout animation", () => {
    const tile = DOM.queue.querySelectorAll(".queue-tile")[1];
    const animation = tile.anim;
    assert.ok(animation);
    Queue.teardown();
    assert.equal(animation.cancelled, true);
    assert.equal(DOM.queue.children.length, 0);
});
