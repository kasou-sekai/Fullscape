import assert from "node:assert/strict";
import { test, after } from "node:test";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const dir = await mkdtemp(join(tmpdir(), "fullscape-queue-layout-"));
await build({
    entryPoints: ["src/ui/components/Queue/layout.ts"],
    bundle: true,
    format: "esm",
    outfile: join(dir, "layout.mjs"),
});
const { layoutQueue } = await import(pathToFileURL(join(dir, "layout.mjs")));
after(() => rm(dir, { recursive: true, force: true }));
test("masonry never overlaps or overflows at narrow, medium and wide widths", () => {
    for (const width of [220, 320, 399, 400, 559, 560, 740, 1100]) {
        const { tiles, height } = layoutQueue(width, 60);
        for (let i = 0; i < tiles.length; i++) {
            const a = tiles[i];
            assert.ok(a.x >= 0 && a.x + a.width <= width + 0.01);
            assert.ok(a.y + a.width <= height + 0.01);
            for (let j = i + 1; j < tiles.length; j++) {
                const b = tiles[j];
                assert.ok(
                    a.x + a.width <= b.x + 0.01 ||
                        b.x + b.width <= a.x + 0.01 ||
                        a.y + a.width <= b.y + 0.01 ||
                        b.y + b.width <= a.y + 0.01,
                );
            }
        }
    }
});
test("wide layout features the first artwork with staggered columns", () => {
    const width = 640;
    const { tiles, columns, labels } = layoutQueue(width, 13);
    assert.equal(columns, 4);
    assert.ok(tiles[0].width > tiles[1].width * 2);
    assert.notEqual(tiles[1].y, tiles[2].y);
    assert.notEqual(tiles[2].y - 42, tiles[3].y - 42);
    assert.equal(tiles[3].x, 0);
    assert.equal(tiles[4].x, tiles[1].x / 2);
    assert.equal(labels.queue.x + labels.queue.width, width);
    assert.ok(layoutQueue(640, 0).height > 0);
});
test("wide reading order follows visible rows instead of the masonry fill order", () => {
    assert.deepEqual(layoutQueue(640, 11).readingOrder, [0, 1, 2, 5, 6, 3, 4, 9, 10, 7, 8]);
});
test("large artwork reads both complete right-hand rows before restarting on the left", () => {
    for (const caption of [62, 150, 320]) {
        const { tiles, readingOrder } = layoutQueue(1100, 13, caption);
        assert.ok(tiles[5].y + tiles[5].width <= tiles[0].y + tiles[0].width);
        assert.ok(tiles[9].y + tiles[9].width > tiles[0].y + tiles[0].width);
        assert.deepEqual(readingOrder, [0, 1, 2, 5, 6, 3, 4, 9, 10, 7, 8, 11, 12]);
    }
});
test("three columns align both headings with the first pair of lanes", () => {
    const { tiles, readingOrder } = layoutQueue(560, 10);
    assert.equal(tiles[0].y, tiles[1].y);
    assert.equal(tiles[1].x, tiles[2].x);
    assert.ok(tiles[2].y + tiles[2].width <= tiles[0].y + tiles[0].width);
    assert.equal(tiles[3].x, 0);
    assert.ok(tiles[4].y >= tiles[0].y + tiles[0].width + 62);
    assert.ok(Math.abs(tiles[5].y - tiles[3].y) < 0.01);
    assert.deepEqual(readingOrder, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});
test("the three-column right lane keeps one gap above and below the feature boundary", () => {
    for (const width of [320, 503, 559, 599.99]) {
        for (const caption of [34, 62, 150]) {
            const { tiles } = layoutQueue(width, 12, caption);
            const rightLane = tiles.filter((tile) => tile.x === tiles[1].x);
            const columnGap = (width - 3 * tiles[1].width) / 2;
            assert.equal(rightLane.length, 5);
            for (let index = 1; index < rightLane.length; index++) {
                const previous = rightLane[index - 1];
                const current = rightLane[index];
                assert.ok(
                    Math.abs(current.y - previous.y - previous.width - columnGap) < 0.01,
                    `width ${width}, caption ${caption}, right-lane tile ${index + 1}`,
                );
            }
        }
    }
});
test("the feature spans two cells and their gap at every supported column count", () => {
    for (const width of [220, 319, 320, 420, 599, 600, 1100]) {
        const { tiles, columns } = layoutQueue(width, 8);
        const gap = (width - columns * tiles[1].width) / (columns - 1);
        assert.ok(Math.abs(tiles[0].width - (2 * tiles[1].width + gap)) < 0.001);
    }
});
test("the narrow heading lines up with the left card and leaves a gap above the right", () => {
    for (const captionHeight of [34, 110]) {
        const { tiles, labels, columns, captionGap } = layoutQueue(308, 6, captionHeight, {
            viewportHeight: 261,
            queueLabelHeight: 18,
        });
        assert.equal(columns, 2);
        assert.equal(tiles[0].width, 191);
        const headingGap = tiles[0].y - 18;
        assert.equal(
            labels.queue.y,
            tiles[0].y + tiles[0].width + captionGap + captionHeight + headingGap,
        );
        assert.equal(tiles[1].y, labels.queue.y);
        assert.ok(Math.abs(tiles[2].y - labels.queue.y - 18 - headingGap) < 0.001);
        assert.equal(tiles[2].x, labels.queue.x);
    }
});
test("both headings leave the same gap above artwork at every supported column count", () => {
    for (const width of [308, 319, 320, 503, 599, 600, 1285]) {
        for (const queueLabelHeight of [18, 35, 80]) {
            const { tiles, labels } = layoutQueue(width, 12, 62, { queueLabelHeight });
            const firstRight = tiles.find((tile, index) => index > 0 && tile.x === labels.queue.x);
            const upNextGap = tiles[0].y - labels.upNext.y - queueLabelHeight;
            const queueGap = firstRight.y - labels.queue.y - queueLabelHeight;
            assert.ok(upNextGap > 0);
            assert.ok(Math.abs(queueGap - upNextGap) < 0.001);
        }
    }
});
test("artwork, heading and caption gaps retain their 1080p proportions at 4K", () => {
    const spacingAt = (width, queueLabelHeight) => {
        const { tiles, labels, captionGap } = layoutQueue(width, 12, 62, { queueLabelHeight });
        return [
            tiles[2].x - tiles[1].x - tiles[1].width,
            tiles[0].y - labels.upNext.y - queueLabelHeight,
            captionGap,
        ];
    };
    const standard = spacingAt(634, 40);
    const highResolution = spacingAt(1268, 80);
    assert.deepEqual(standard, [18, 20, 10]);
    assert.deepEqual(
        highResolution,
        standard.map((gap) => gap * 2),
    );
});
test("reading order includes every tile exactly once at responsive widths", () => {
    for (const width of [220, 320, 419, 420, 559, 600, 740, 1100]) {
        for (const count of [0, 1, 2, 11, 40]) {
            const { readingOrder } = layoutQueue(width, count);
            assert.deepEqual(
                readingOrder.slice().sort((a, b) => a - b),
                [...Array(count).keys()],
            );
        }
    }
});
test("wrapped Up Next metadata reserves its measured vertical space", () => {
    const compact = layoutQueue(640, 13, 62);
    const wrapped = layoutQueue(640, 13, 150);
    assert.ok(wrapped.height > compact.height);
    assert.ok(wrapped.tiles.some((tile, index) => tile.y > compact.tiles[index].y));
});
