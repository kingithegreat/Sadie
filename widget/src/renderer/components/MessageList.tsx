import React, { useEffect, useRef, useState, useCallback } from "react";
import type { ChatMessage } from "../types";
import { MessageBubble } from "./MessageBubble";
import { getDailyQuote, getDailyJoke } from '../../shared/daily-content';
import { Wordmark } from './Logo';

export function MessageList({
  messages,
  onCancel,
  onRetry,
  onOpenSettings,
  onReattach,
  onBookmark,
  onReact,
  onEdit,
  onSendToMediaStudio,
  onSendToAutomation,
}: {
  messages: ChatMessage[];
  onCancel: (assistantId: string) => void;
  onRetry: (assistantId: string) => void;
  onOpenSettings?: () => void;
  onReattach?: (kind: 'images' | 'documents') => void;
  onBookmark?: (messageId: string) => void;
  onReact?: (messageId: string, emoji: string) => void;
  onEdit?: (messageId: string, newContent: string) => void;
  onSendToMediaStudio?: (message: ChatMessage) => void;
  onSendToAutomation?: (message: ChatMessage) => void;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [showBookmarksOnly, setShowBookmarksOnly] = useState(false);

  // Detect when user scrolls away from the bottom
  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    const atBottom = scrollHeight - scrollTop - clientHeight < 80;
    setAutoScroll(atBottom);
    setShowScrollBtn(!atBottom);
  }, []);

  useEffect(() => {
    if (autoScroll) {
      endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages, autoScroll]);

  const scrollToBottom = useCallback(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    setAutoScroll(true);
    setShowScrollBtn(false);
  }, []);

  // Show welcome message if no messages
  if (messages.length === 0) {
    const quote = getDailyQuote();
    const joke = getDailyJoke();
    return (
      <div className="welcome-container">
        <Wordmark size={64} className="welcome-logo" />
        <h2 className="welcome-title">Hello! I'm HomeBot</h2>
        <p className="welcome-subtitle">
          Your personal desktop AI assistant — just type what you need in plain English, drop in a file, or pick a starter below.
        </p>
        <div className="welcome-quick-guide" aria-label="Quick start guide">
          <div className="welcome-guide-card">
            <span className="welcome-guide-step">1</span>
            <div>
              <strong>Ask anything</strong>
              <span>Type below or click the mic to talk — no commands or setup needed.</span>
            </div>
          </div>
          <div className="welcome-guide-card">
            <span className="welcome-guide-step">2</span>
            <div>
              <strong>Drop files &amp; images</strong>
              <span>Drag a PDF, Word doc, or screenshot straight into the box to discuss it.</span>
            </div>
          </div>
          <div className="welcome-guide-card">
            <span className="welcome-guide-step">3</span>
            <div>
              <strong>Pop open anywhere</strong>
              <span>Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> anytime to show or hide HomeBot.</span>
            </div>
          </div>
        </div>
        <div className="daily-content">
          <div className="daily-card daily-quote">
            <span className="daily-label">Quote of the Day</span>
            <blockquote>"{quote.text}"</blockquote>
            <cite>— {quote.author}</cite>
          </div>
          <div className="daily-card daily-joke">
            <span className="daily-label">Joke of the Day</span>
            <p>{joke}</p>
          </div>
        </div>
      </div>
    );
  }

  const bookmarkCount = messages.filter(m => m.bookmarked).length;
  const displayMessages = showBookmarksOnly ? messages.filter(m => m.bookmarked) : messages;

  // Compute date separator labels
  const dateLabelForMsg = (msg: ChatMessage): string => {
    if (!msg.createdAt) return '';
    const d = new Date(msg.createdAt);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diffDays = Math.round((today.getTime() - msgDay.getTime()) / 86400000);
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  };

  // Track which date labels have been shown
  let lastDateLabel = '';

  return (
    <div
      className="message-list"
      role="log"
      aria-live="polite"
      aria-label="Conversation messages"
      ref={containerRef}
      onScroll={handleScroll}
    >
      {bookmarkCount > 0 && (
        <div className="bookmarks-filter-bar">
          <button
            className={`bookmarks-filter-btn${showBookmarksOnly ? ' active' : ''}`}
            onClick={() => setShowBookmarksOnly(prev => !prev)}
            aria-label={showBookmarksOnly ? 'Show all messages' : 'Show bookmarks only'}
          >
            ★ {showBookmarksOnly ? 'Show all' : `Bookmarks (${bookmarkCount})`}
          </button>
        </div>
      )}
      {displayMessages.map((m) => {
        const label = dateLabelForMsg(m);
        const showSeparator = label && label !== lastDateLabel;
        if (showSeparator) lastDateLabel = label;
        return (
          <React.Fragment key={m.id}>
            {showSeparator && (
              <div className="date-separator" role="separator">
                <span className="date-separator-label">{label}</span>
              </div>
            )}
            <MessageBubble
              message={m}
              onCancel={onCancel}
              onRetry={onRetry}
              onOpenSettings={onOpenSettings}
              onReattach={onReattach}
              onBookmark={onBookmark}
              onReact={onReact}
              onEdit={onEdit}
              onSendToMediaStudio={onSendToMediaStudio}
              onSendToAutomation={onSendToAutomation}
            />
          </React.Fragment>
        );
      })}
      <div ref={endRef} />
      {showScrollBtn && (
        <button
          className="scroll-to-bottom-btn"
          onClick={scrollToBottom}
          aria-label="Scroll to bottom"
          title="Scroll to bottom"
        >
          ↓
        </button>
      )}
    </div>
  );
}

export default MessageList;
