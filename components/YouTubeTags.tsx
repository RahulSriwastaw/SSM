import React from 'react';
import { normalizeYoutubeTags, youtubeTagsLength } from '../services/socialMedia';

export default function YouTubeTags({ value, onChange, onGenerate, disabled = false }: {
  value: string[] | null; onChange: (value: string[] | null) => void;
  onGenerate?: () => void; disabled?: boolean;
}) {
  const count = youtubeTagsLength(normalizeYoutubeTags(value, Infinity));
  return <div className="space-y-2 border border-line rounded-xl p-3">
    <label className="block"><span className="field-label">YouTube tags</span>
      <textarea aria-label="YouTube tags" className="textarea min-h-20" disabled={disabled} value={value?.join(',') ?? ''}
        placeholder="Hindi lesson, learning, study tips"
        onChange={e => onChange(e.target.value ? e.target.value.split(',') : [])} />
    </label>
    <p className={`text-xs ${count > 500 ? 'text-danger' : 'text-ink-3'}`}>{count}/500 · Separate keywords with commas. They go into the YouTube Tags field.</p>
    {onGenerate && <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={onGenerate}>Generate tags with AI</button>}
    {value === null && <p className="text-xs text-ink-3">AI will prepare tags based on the content.</p>}
  </div>;
}
