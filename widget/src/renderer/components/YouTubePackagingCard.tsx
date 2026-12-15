/**
 * YouTubePackagingCard — HomeBot's One-Click YouTube Packaging & Thumbnail Studio.
 *
 * Generates 3 high-CTR title angles, scaled chapter timestamps, SEO description,
 * deduplicated tags & hashtags, and a high-impact PNG thumbnail (1280x720 or
 * 1080x1920) directly from any local video file.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type {
  YouTubePackageFormat,
  YouTubePackageInput,
  YouTubePackageResult,
} from '../../shared/youtube-packaging';

export interface YouTubePackagingCardProps {
  compact?: boolean;
  initialVideoPath?: string;
  initialTopic?: string;
}

const TITLE_ANGLES = ['Curiosity / Hook', 'Direct Value', 'Story / BTS'] as const;

function toLocalFileUrl(filePath: string): string {
  if (!filePath) return '';
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return encodeURI(`file:///${normalized}`).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

export const YouTubePackagingCard: React.FC<YouTubePackagingCardProps> = ({
  compact = false,
  initialVideoPath = '',
  initialTopic = '',
}) => {
  const [videoPath, setVideoPath] = useState<string>(initialVideoPath);
  const [topic, setTopic] = useState<string>(initialTopic);
  const [thumbnailHeadline, setThumbnailHeadline] = useState<string>('');
  const [format, setFormat] = useState<YouTubePackageFormat>('landscape');
  const [channelName, setChannelName] = useState<string>('');

  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [result, setResult] = useState<YouTubePackageResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [thumbVersion, setThumbVersion] = useState<number>(0);

  const api = (window as any).electron;

  useEffect(() => {
    if (initialVideoPath) setVideoPath(initialVideoPath);
  }, [initialVideoPath]);

  useEffect(() => {
    if (initialTopic) setTopic(initialTopic);
  }, [initialTopic]);

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      setNotice('Could not access clipboard.');
    }
  }, []);

  const handleGenerate = useCallback(async () => {
    const src = videoPath.trim();
    if (!src) {
      setError('Enter a local video file path first.');
      return;
    }

    if (typeof api?.packagingGenerate !== 'function') {
      setError('YouTube Packaging IPC is not connected in this build.');
      return;
    }

    setBusy(true);
    setError('');
    setNotice('');

    try {
      const payload: YouTubePackageInput = {
        videoPath: src,
        topic: topic.trim() || undefined,
        thumbnailHeadline: thumbnailHeadline.trim() || undefined,
        format,
        channelName: channelName.trim() || undefined,
      };
      const res = await api.packagingGenerate(payload);
      const pkg: YouTubePackageResult | null =
        res?.ok && (res.package || res.result)
          ? ((res.package || res.result) as YouTubePackageResult)
          : res && Array.isArray(res.titles) && typeof res.thumbnailPath === 'string'
            ? (res as YouTubePackageResult)
            : null;

      if (pkg) {
        setResult(pkg);
        setThumbVersion((v) => v + 1);
        setNotice(
          `Generated ${pkg.titles.length} CTR titles, ${pkg.chapters.length} chapters & verified ${pkg.format === 'short' ? '1080×1920' : '1280×720'} thumbnail.`,
        );
      } else {
        setError(res?.error || 'Could not generate YouTube package.');
      }
    } catch (err: any) {
      setError(err?.message || 'Could not generate YouTube package.');
    } finally {
      setBusy(false);
    }
  }, [api, videoPath, topic, thumbnailHeadline, format, channelName]);

  const handleBrowseVideo = useCallback(async () => {
    if (typeof api?.pickVideoFile !== 'function') return;
    setError('');
    try {
      const res = await api.pickVideoFile();
      if (res?.ok && res.filePath) {
        setVideoPath(res.filePath);
        setNotice(`Selected video: ${res.filePath}`);
      } else if (res && !res.cancelled && res.error) {
        setError(res.error);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not pick video file.');
    }
  }, [api]);

  const handleOpenFile = useCallback(
    async (filePath: string) => {
      try {
        await api?.openFile?.(filePath);
      } catch {
        /* ignore */
      }
    },
    [api],
  );

  const handleRevealFolder = useCallback(
    async (filePath: string) => {
      try {
        await api?.showInFolder?.(filePath);
      } catch {
        /* ignore */
      }
    },
    [api],
  );

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '6px 9px',
    borderRadius: 6,
    border: '1px solid rgba(255, 255, 255, 0.14)',
    background: 'rgba(15, 23, 42, 0.65)',
    color: 'var(--text-primary, #f1f5f9)',
    fontSize: '0.76rem',
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '0.68rem',
    color: 'var(--text-muted, #94a3b8)',
    marginBottom: 3,
    fontWeight: 600,
  };

  return (
    <section
      aria-label="YouTube Packaging & Thumbnail Studio"
      style={{
        marginTop: compact ? 8 : 12,
        padding: compact ? 10 : '14px 16px',
        background:
          'linear-gradient(135deg, rgba(239, 68, 68, 0.10), rgba(15, 23, 42, 0.58))',
        borderRadius: 10,
        border: '1px solid rgba(248, 113, 113, 0.28)',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: compact ? '0.84rem' : '0.94rem', fontWeight: 700 }}>
            📦 YouTube Packaging &amp; Thumbnail Studio
          </span>
          <span
            style={{
              padding: '2px 7px',
              borderRadius: 999,
              fontSize: '0.65rem',
              fontWeight: 700,
              background: 'rgba(239, 68, 68, 0.16)',
              color: '#fca5a5',
              border: '1px solid rgba(248, 113, 113, 0.35)',
            }}
          >
            {format === 'short' ? '9:16 Short · 1080×1920' : '16:9 Landscape · 1280×720'}
          </span>
        </div>
      </div>

      {/* Video File Path */}
      <div style={{ marginTop: 10 }}>
        <label style={labelStyle} htmlFor="ytpkg-video-path">
          Video File Path (inside your user folder)
        </label>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input
            id="ytpkg-video-path"
            type="text"
            value={videoPath}
            onChange={(e) => setVideoPath(e.target.value)}
            placeholder="C:\Users\you\Videos\episode-01.mp4"
            style={{ ...inputStyle, flex: '1 1 220px' }}
          />
          {typeof api?.pickVideoFile === 'function' && (
            <button
              type="button"
              className="ms-btn"
              style={{ padding: '5px 10px', fontSize: '0.74rem', whiteSpace: 'nowrap' }}
              disabled={busy}
              onClick={() => void handleBrowseVideo()}
            >
              📂 Browse…
            </button>
          )}
        </div>
      </div>

      {/* Topic, Headline, Format & Channel */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
          gap: 8,
          marginTop: 9,
        }}
      >
        <div>
          <label style={labelStyle} htmlFor="ytpkg-topic">
            Topic / Working Title
          </label>
          <input
            id="ytpkg-topic"
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="Ancient Pyramids Engineering"
            style={inputStyle}
          />
        </div>
        <div>
          <label style={labelStyle} htmlFor="ytpkg-headline">
            Thumbnail Headline (optional)
          </label>
          <input
            id="ytpkg-headline"
            type="text"
            value={thumbnailHeadline}
            onChange={(e) => setThumbnailHeadline(e.target.value)}
            placeholder="THE HIDDEN SECRET"
            style={inputStyle}
          />
        </div>
        <div>
          <label style={labelStyle} htmlFor="ytpkg-format">
            Format
          </label>
          <select
            id="ytpkg-format"
            value={format}
            onChange={(e) => setFormat(e.target.value as YouTubePackageFormat)}
            style={inputStyle}
          >
            <option value="landscape">16:9 Landscape (1280×720)</option>
            <option value="short">9:16 Short (1080×1920)</option>
          </select>
        </div>
        <div>
          <label style={labelStyle} htmlFor="ytpkg-channel">
            Channel Name (optional)
          </label>
          <input
            id="ytpkg-channel"
            type="text"
            value={channelName}
            onChange={(e) => setChannelName(e.target.value)}
            placeholder="Ancient Pathways"
            style={inputStyle}
          />
        </div>
      </div>

      {/* One-Click Action */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 11, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="ms-btn ms-btn--primary"
          style={{ padding: '6px 14px', fontSize: '0.78rem', fontWeight: 700 }}
          disabled={busy || !videoPath.trim()}
          onClick={() => void handleGenerate()}
        >
          {busy ? 'Generating Package & Thumbnail…' : '✨ Generate Titles, Chapters & Thumbnail'}
        </button>
      </div>

      {notice && (
        <p style={{ fontSize: '0.72rem', color: '#34d399', margin: '7px 0 0' }}>{notice}</p>
      )}
      {error && (
        <p style={{ fontSize: '0.72rem', color: '#f87171', margin: '7px 0 0' }}>{error}</p>
      )}

      {/* Generated Output */}
      {result && (
        <div
          style={{
            marginTop: 12,
            borderTop: '1px solid rgba(255, 255, 255, 0.09)',
            paddingTop: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* 3 Clickable / Copyable CTR Titles */}
          <div>
            <div style={labelStyle}>High-CTR Title Angles (click to copy)</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {result.titles.map((titleText, idx) => {
                const key = `title-${idx}`;
                const copied = copiedKey === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => void copyText(key, titleText)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 9px',
                      borderRadius: 7,
                      textAlign: 'left',
                      cursor: 'pointer',
                      background: copied
                        ? 'rgba(16, 185, 129, 0.16)'
                        : 'rgba(15, 23, 42, 0.5)',
                      border: copied
                        ? '1px solid rgba(52, 211, 153, 0.5)'
                        : '1px solid rgba(255, 255, 255, 0.09)',
                      color: 'var(--text-primary, #f1f5f9)',
                      fontSize: '0.75rem',
                    }}
                  >
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span
                        style={{
                          display: 'inline-block',
                          marginRight: 6,
                          padding: '1px 6px',
                          borderRadius: 999,
                          fontSize: '0.62rem',
                          fontWeight: 700,
                          background: 'rgba(245, 158, 11, 0.18)',
                          color: '#fbbf24',
                        }}
                      >
                        {TITLE_ANGLES[idx] ?? `Angle ${idx + 1}`}
                      </span>
                      <strong>{titleText}</strong>
                    </span>
                    <span
                      style={{
                        fontSize: '0.66rem',
                        color: copied ? '#34d399' : 'var(--text-muted, #94a3b8)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {copied ? '✓ Copied' : '📋 Copy'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Copyable SEO Description + Chapters */}
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                marginBottom: 4,
              }}
            >
              <span style={{ ...labelStyle, marginBottom: 0 }}>
                SEO Description &amp; Chapters ({result.chapters.length} chapters · {result.durationSec}s)
              </span>
              <button
                type="button"
                className="ms-btn"
                style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                onClick={() => void copyText('desc', result.description)}
              >
                {copiedKey === 'desc' ? '✓ Copied Description' : '📋 Copy Description & Chapters'}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                padding: '8px 10px',
                borderRadius: 7,
                background: 'rgba(15, 23, 42, 0.6)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                color: 'var(--text-primary, #e2e8f0)',
                fontSize: '0.71rem',
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 165,
                overflowY: 'auto',
                fontFamily: 'inherit',
              }}
            >
              {result.description}
            </pre>
          </div>

          {/* Hashtag Chips & Tags */}
          {result.hashtags.length > 0 && (
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 4,
                }}
              >
                <span style={{ ...labelStyle, marginBottom: 0 }}>
                  Hashtags &amp; Keywords ({result.tags.length} tags)
                </span>
                <button
                  type="button"
                  className="ms-btn"
                  style={{ padding: '2px 8px', fontSize: '0.68rem' }}
                  onClick={() => void copyText('tags', result.tags.join(', '))}
                >
                  {copiedKey === 'tags' ? '✓ Copied Tags' : '📋 Copy CSV Tags'}
                </button>
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {result.hashtags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => void copyText(`hash-${tag}`, tag)}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 999,
                      fontSize: '0.68rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: 'rgba(56, 189, 248, 0.14)',
                      color: '#7dd3fc',
                      border: '1px solid rgba(56, 189, 248, 0.3)',
                    }}
                    title="Click to copy hashtag"
                  >
                    {copiedKey === `hash-${tag}` ? '✓' : tag}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Thumbnail Preview + Path + Open / Reveal Buttons */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 10px',
              borderRadius: 7,
              background: 'rgba(15, 23, 42, 0.55)',
              border: '1px solid rgba(255, 255, 255, 0.09)',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: '1 1 220px' }}>
              <img
                src={result.thumbnailDataUrl || `${toLocalFileUrl(result.thumbnailPath)}?v=${thumbVersion}`}
                alt="Generated YouTube thumbnail preview"
                style={{
                  width: result.format === 'short' ? 46 : 96,
                  height: result.format === 'short' ? 82 : 54,
                  objectFit: 'cover',
                  borderRadius: 5,
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  flexShrink: 0,
                  background: '#09090b',
                }}
              />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#f1f5f9' }}>
                  Thumbnail PNG Ready
                </div>
                <div
                  style={{
                    fontSize: '0.67rem',
                    color: 'var(--text-muted, #94a3b8)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={result.thumbnailPath}
                >
                  {result.thumbnailPath}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="ms-btn"
                style={{ padding: '3px 9px', fontSize: '0.7rem' }}
                onClick={() => void handleOpenFile(result.thumbnailPath)}
              >
                🖼 Open PNG
              </button>
              <button
                type="button"
                className="ms-btn"
                style={{ padding: '3px 9px', fontSize: '0.7rem' }}
                onClick={() => void handleRevealFolder(result.thumbnailPath)}
              >
                📁 Reveal
              </button>
              <button
                type="button"
                className="ms-btn"
                style={{ padding: '3px 9px', fontSize: '0.7rem' }}
                onClick={() => void handleOpenFile(result.packageJsonPath)}
              >
                📄 Package JSON
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

export default YouTubePackagingCard;
