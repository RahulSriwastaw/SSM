import React from 'react';

/**
 * "Crop image" and "Create SVG" under a question. Both open the page Multi-Crop tool with this question selected:
 * drag around each figure (question, options, solution), then Enter attaches them all. "Create SVG" starts new crops as SVG.
 */
export function QuestionFigureActions({ image, open }: { image?: string; open: (mode: 'crop' | 'svg') => void }) {
  return <div className="flex flex-wrap items-center gap-2">
    <button className="btn btn-secondary btn-sm" disabled={!image} onClick={() => open('crop')}
      title="Open the page, drag around each figure of this question, press Enter to attach them">Crop image</button>
    <button className="btn btn-secondary btn-sm" disabled={!image} onClick={() => open('svg')}
      title="Same as Crop image, but each crop is redrawn as a clean SVG (made in the background while you crop)">Create SVG</button>
    {!image && <span>Original page image unavailable</span>}
  </div>;
}
