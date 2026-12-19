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
test("the queue beside lyrics keeps four lanes regardless of height and width", () => {
    for (const width of [260, 440, 640, 804]) {
        const { columns, tiles, labels } = layoutQueue(width, 20, 72, { split: true, viewportHeight: 350 });
        assert.equal(columns, 4);
        assert.equal(new Set(tiles.map(({ x }) => x)).size, 4);
        assert.ok(Math.abs(labels.queue.x + labels.queue.width - width) < 0.01);
        assert.equal(tiles[1].x, tiles[3].x);
        assert.equal(tiles[2].x, tiles[4].x);
        assert.equal(tiles[5].x, 0);
    }
    assert.ok(layoutQueue(804, 20).columns > 4);
});
test("masonry never overlaps or overflows at narrow, medium and wide widths", () => {
    for (const width of [220, 320, 399, 400, 559, 560, 740, 1100, 1600, 2560]) {
        const { tiles, height } = layoutQueue(width, 60, 62, { viewportHeight: 420 });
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
    assert.notEqual(tiles[2].y, tiles[5].y);
    assert.equal(tiles[5].x, 0);
    assert.equal(tiles[6].x, tiles[1].x / 2);
    assert.equal(labels.queue.x + labels.queue.width, width);
    assert.ok(layoutQueue(640, 0).height > 0);
});
test("wide layouts fill two right-hand rows in playback order before wrapping left", () => {
    for (const width of [640, 800, 1100, 1600]) {
        const { columns } = layoutQueue(width, 1);
        const rowSize = columns - 2;
        for (const caption of [62, 150, 320]) {
            const { tiles } = layoutQueue(width, 2 * rowSize + 3, caption);
            const [lead, ...rest] = tiles;
            const right = rest.slice(0, 2 * rowSize);
            const left = rest.slice(2 * rowSize);
            assert.ok(right.every(({ x, y, width }) =>
                x >= lead.x + lead.width && y + width <= lead.y + lead.width + 0.01,
            ));
            const firstRow = right.slice(0, rowSize);
            const secondRow = right.slice(rowSize);
            assert.ok(firstRow.every((tile, index) => index === 0 || tile.x > firstRow[index - 1].x));
            assert.ok(firstRow.every((tile, index) => index === 0 || tile.y !== firstRow[index - 1].y));
            assert.equal(firstRow.at(-1).y, lead.y);
            assert.deepEqual(secondRow.map(({ x }) => x), firstRow.map(({ x }) => x));
            assert.ok(secondRow.every((tile, index) => tile.y > firstRow[index].y));
            assert.ok(left.every(({ x, y }) => x < lead.x + lead.width && y > lead.y));
        }
    }
});
test("a short queue uses the space next to Up Next before adding a row below it", () => {
    const { tiles } = layoutQueue(1100, 10);
    const [lead, ...rest] = tiles;
    assert.ok(rest.every(({ x }) => x >= lead.x + lead.width));
});
test("three columns align both headings with the first pair of lanes", () => {
    const { tiles } = layoutQueue(560, 10);
    assert.equal(tiles[0].y, tiles[1].y);
    assert.equal(tiles[1].x, tiles[2].x);
    assert.ok(tiles[2].y + tiles[2].width <= tiles[0].y + tiles[0].width);
    assert.equal(tiles[3].x, 0);
    assert.ok(tiles[4].y >= tiles[0].y + tiles[0].width + 62);
    assert.ok(Math.abs(tiles[5].y - tiles[3].y) < 0.01);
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
test("artwork, heading and caption gaps stop growing at the reference panel width", () => {
    const spacingAt = (width, queueLabelHeight) => {
        const { tiles, labels, columns, captionGap } = layoutQueue(width, 12, 62, { queueLabelHeight });
        return [
            (width - columns * tiles[1].width) / (columns - 1),
            tiles[0].y - labels.upNext.y - queueLabelHeight,
            captionGap,
        ];
    };
    const standard = spacingAt(634, 40);
    const highResolution = spacingAt(1268, 80);
    assert.deepEqual(standard, [18, 20, 10]);
    assert.deepEqual(highResolution, standard);
});
test("a wider queue adds columns and a shorter viewport fits more complete covers", () => {
    const tall = { viewportHeight: 650, queueLabelHeight: 40 };
    const short = { ...tall, viewportHeight: 360 };
    const reference = layoutQueue(634, 22, 62, tall);
    const wide = layoutQueue(1100, 22, 62, tall);
    const wideShort = layoutQueue(1100, 22, 62, short);
    assert.equal(reference.columns, 4);
    assert.equal(wide.columns, 7);
    assert.ok(wideShort.columns > wide.columns);
    assert.ok(wide.tiles[1].width <= reference.tiles[1].width + 5);
    const visible = ({ tiles }) =>
        tiles.filter(({ y, width }) => y + width <= short.viewportHeight).length;
    assert.ok(visible(wideShort) > visible(wide));
});
test("wrapped Up Next metadata reserves its measured vertical space", () => {
    const compact = layoutQueue(640, 13, 62);
    const wrapped = layoutQueue(640, 13, 150);
    assert.ok(wrapped.height > compact.height);
    assert.ok(wrapped.tiles.some((tile, index) => tile.y > compact.tiles[index].y));
});
