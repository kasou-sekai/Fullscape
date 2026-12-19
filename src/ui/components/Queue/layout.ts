type Point = { x: number; y: number };
type Tile = Point & { width: number };
type QueueLayoutMeasurements = {
    viewportHeight?: number;
    queueLabelHeight?: number;
    split?: boolean;
};

// Width of the queue grid in the standard 1920 × 1080 layout.
const REFERENCE_GRID_WIDTH = 634;
const MIN_WIDE_COLUMN_PITCH = 125;

/** Place tracks in playback order, starting with the rows beside Up Next. */
export function layoutQueue(
    width: number,
    count: number,
    leadCaption = 62,
    { viewportHeight = Infinity, queueLabelHeight, split = false }: QueueLayoutMeasurements = {},
) {
    // A shorter viewport uses a smaller target column pitch to fit more cover rows.
    const targetPitch = Math.max(
        MIN_WIDE_COLUMN_PITCH,
        Math.min(REFERENCE_GRID_WIDTH / 4, (viewportHeight - (queueLabelHeight ?? 40)) / 3),
    );
    const adaptiveColumns = width < 320 ? 2 : width < 600 ? 3 : Math.max(4, Math.round(width / targetPitch));
    const columns = split ? 4 : adaptiveColumns;
    // Keep most of the featured square in view even in a short two-column window.
    const gridWidth = columns === 2 ? Math.min(width, Math.max(186, viewportHeight - 70)) : width;
    const gridLeft = (width - gridWidth) / 2;
    const scale = Math.min(1, gridWidth / REFERENCE_GRID_WIDTH);
    const gap = 18 * scale;
    const headingGap = 20 * scale;
    const captionGap = 10 * scale;
    const unit = (gridWidth - gap * (columns - 1)) / columns;
    const pitch = unit + gap;
    const labelHeight = queueLabelHeight ?? 40 * scale;
    const leadSize = 2 * unit + gap;
    const leadY = labelHeight + headingGap;
    const leadBottom = leadY + leadSize;
    const captionBottom = leadBottom + captionGap + leadCaption;
    const queueLabelY = columns === 2 && count > 1 ? captionBottom + headingGap : 0;
    const tiles: Tile[] = count ? [{ x: gridLeft, y: leadY, width: leadSize }] : [];
    let height = count ? captionBottom : labelHeight;

    const firstBelow = leadBottom + gap;
    // The caption occupies the right half under the feature. Leave the left
    // column free and give the other streams their own starting heights.
    const belowCaption = Math.max(firstBelow, captionBottom);
    const stagger = Math.min(leadY / 2, unit / 4);
    const laneTops =
        columns === 2
            ? [queueLabelY, queueLabelY + leadY]
            : [
                  firstBelow,
                  belowCaption,
                  ...Array.from({ length: columns - 3 }, (_, lane) => (lane % 2) * stagger),
                  leadY,
              ];

    if (columns === 3) {
        for (let index = 1; index < Math.min(count, 3); index++) {
            const y = laneTops[2];
            tiles.push({ x: gridLeft + 2 * pitch, y, width: unit });
            height = Math.max(height, y + unit);
            laneTops[2] += pitch;
        }
    }

    // Fill both rows beside the featured cover before using the lanes below it.
    const rightLanes = columns >= 4 ? columns - 2 : 0;
    const rightSlots = 2 * rightLanes;
    const firstRemaining = tiles.length;
    for (let index = firstRemaining; index < count; index++) {
        const offset = index - firstRemaining;
        const lane = offset < rightSlots ? 2 + (offset % rightLanes) : (offset - rightSlots) % columns;
        const y = laneTops[lane];
        tiles.push({ x: gridLeft + lane * pitch, y, width: unit });
        height = Math.max(height, y + unit);
        laneTops[lane] += pitch;
    }

    return {
        tiles,
        height,
        columns,
        captionGap,
        labels: {
            upNext: { x: gridLeft, y: 0 },
            queue: { x: gridLeft + (columns - 1) * pitch, y: queueLabelY, width: unit },
        },
    };
}
