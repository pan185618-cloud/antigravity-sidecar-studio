(function (global) {
  'use strict';

  const SQUIRCLE_ICONS = new Set([
    'hero-workspace',
    'dir',
    'dir-open',
    'docx',
    'xlsx',
    'pptx',
    'pdf',
    'markdown',
    'code-py',
    'code-html',
    'code-json',
    'code',
    'image',
    'video',
    'other',
  ]);

  const sprite = `
    <defs>
      <linearGradient id="wsg-hero" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#38BDF8"/>
        <stop offset="52%" stop-color="#3B82F6"/>
        <stop offset="100%" stop-color="#1D4ED8"/>
      </linearGradient>
      <linearGradient id="wsg-folder-back" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38BDF8"/>
        <stop offset="100%" stop-color="#0284C7"/>
      </linearGradient>
      <linearGradient id="wsg-folder-front" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#7DD3FC"/>
        <stop offset="100%" stop-color="#0A84FF"/>
      </linearGradient>
      <linearGradient id="wsg-folder-open" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#BAE6FD"/>
        <stop offset="100%" stop-color="#0EA5E9"/>
      </linearGradient>
      <linearGradient id="wsg-docx" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#60A5FA"/>
        <stop offset="100%" stop-color="#1D4ED8"/>
      </linearGradient>
      <linearGradient id="wsg-xlsx" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#4ADE80"/>
        <stop offset="100%" stop-color="#059669"/>
      </linearGradient>
      <linearGradient id="wsg-pptx" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FFB347"/>
        <stop offset="100%" stop-color="#EA580C"/>
      </linearGradient>
      <linearGradient id="wsg-pdf" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FF6B6B"/>
        <stop offset="100%" stop-color="#DC2626"/>
      </linearGradient>
      <linearGradient id="wsg-notes-bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FFFFFF"/>
        <stop offset="100%" stop-color="#E2E8F0"/>
      </linearGradient>
      <linearGradient id="wsg-notes-top" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FCD34D"/>
        <stop offset="100%" stop-color="#F59E0B"/>
      </linearGradient>
      <linearGradient id="wsg-py" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3B82F6"/>
        <stop offset="100%" stop-color="#1E3A8A"/>
      </linearGradient>
      <linearGradient id="wsg-html" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38BDF8"/>
        <stop offset="100%" stop-color="#0369A1"/>
      </linearGradient>
      <linearGradient id="wsg-json" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#818CF8"/>
        <stop offset="100%" stop-color="#4338CA"/>
      </linearGradient>
      <linearGradient id="wsg-code" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#475569"/>
        <stop offset="100%" stop-color="#0F172A"/>
      </linearGradient>
      <linearGradient id="wsg-image" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#A78BFA"/>
        <stop offset="100%" stop-color="#4F46E5"/>
      </linearGradient>
      <linearGradient id="wsg-video" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FB7185"/>
        <stop offset="100%" stop-color="#E11D48"/>
      </linearGradient>
      <linearGradient id="wsg-other" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#94A3B8"/>
        <stop offset="100%" stop-color="#475569"/>
      </linearGradient>
    </defs>

    <symbol id="wsi-classic-hero-workspace" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-hero)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.36)" stroke-width="0.75"/>
      <rect x="5" y="6" width="5.2" height="12" rx="1.6" fill="rgba(255,255,255,0.28)"/>
      <rect x="11.5" y="6" width="7.5" height="12" rx="1.8" fill="#FFFFFF"/>
      <rect x="13" y="8.4" width="4.5" height="1.3" rx="0.65" fill="#2563EB"/>
      <rect x="13" y="11" width="3.8" height="1.1" rx="0.55" fill="#94A3B8"/>
      <rect x="13" y="13.4" width="4.5" height="2.6" rx="0.8" fill="#DBEAFE"/>
    </symbol>

    <symbol id="wsi-classic-dir" viewBox="0 0 24 24">
      <path d="M2.2 6.6C2.2 5.27 3.27 4.2 4.6 4.2h4.15c.68 0 1.32.3 1.76.82l1.02 1.22h7.87c1.33 0 2.4 1.07 2.4 2.4v8.76c0 1.44-1.16 2.6-2.6 2.6H4.8c-1.44 0-2.6-1.16-2.6-2.6V6.6z" fill="url(#wsg-folder-back)"/>
      <rect x="2.2" y="8.1" width="19.6" height="11.7" rx="2.5" fill="url(#wsg-folder-front)"/>
      <line x1="3.4" y1="8.7" x2="20.6" y2="8.7" stroke="rgba(255,255,255,0.42)" stroke-width="0.75" stroke-linecap="round"/>
    </symbol>

    <symbol id="wsi-classic-dir-open" viewBox="0 0 24 24">
      <path d="M2.2 6.4C2.2 5.1 3.25 4.05 4.55 4.05h4.1c.66 0 1.29.29 1.72.8l.95 1.15h7.9c1.3 0 2.35 1.05 2.35 2.35v8.85c0 1.38-1.12 2.5-2.5 2.5H4.7c-1.38 0-2.5-1.12-2.5-2.5V6.4z" fill="url(#wsg-folder-back)"/>
      <path d="M2.7 10.6c.16-.95.98-1.65 1.95-1.65h14.7c.97 0 1.79.7 1.95 1.65l.92 5.8c.2 1.24-.76 2.35-2.01 2.35H3.79c-1.25 0-2.21-1.11-2.01-2.35l.92-5.8z" fill="url(#wsg-folder-open)"/>
      <line x1="4.4" y1="9.6" x2="19.6" y2="9.6" stroke="rgba(255,255,255,0.52)" stroke-width="0.75" stroke-linecap="round"/>
    </symbol>

    <symbol id="wsi-classic-docx" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-docx)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <path d="M7.2 5.5h6.5l3.6 3.6v9.4a1.2 1.2 0 0 1-1.2 1.2H7.2A1.2 1.2 0 0 1 6 18.5V6.7a1.2 1.2 0 0 1 1.2-1.2z" fill="#FFFFFF"/>
      <path d="M13.7 5.5v2.7a.9.9 0 0 0 .9.9h2.7z" fill="#BFDBFE"/>
      <rect x="8.2" y="10.8" width="7" height="1.35" rx="0.68" fill="#2563EB"/>
      <rect x="8.2" y="13.4" width="7" height="1.35" rx="0.68" fill="#60A5FA"/>
      <rect x="8.2" y="16" width="4.8" height="1.35" rx="0.68" fill="#93C5FD"/>
    </symbol>

    <symbol id="wsi-classic-xlsx" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-xlsx)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <rect x="6" y="13.2" width="3.1" height="5.2" rx="1" fill="#FFFFFF" fill-opacity="0.82"/>
      <rect x="10.45" y="9.2" width="3.1" height="9.2" rx="1" fill="#FFFFFF" fill-opacity="0.92"/>
      <rect x="14.9" y="5.8" width="3.1" height="12.6" rx="1" fill="#FFFFFF"/>
    </symbol>

    <symbol id="wsi-classic-pptx" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-pptx)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <rect x="5.4" y="6.2" width="13.2" height="8.8" rx="1.6" fill="#FFFFFF"/>
      <rect x="7.4" y="8.4" width="5.2" height="1.4" rx="0.7" fill="#EA580C"/>
      <rect x="7.4" y="11.1" width="9.2" height="1.3" rx="0.65" fill="#FDBA74"/>
      <path d="M12 15v3.2M9.2 18.4h5.6" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round"/>
    </symbol>

    <symbol id="wsi-classic-pdf" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-pdf)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <path d="M7.2 5.4h6.4l3.6 3.6v9.5a1.2 1.2 0 0 1-1.2 1.2H7.2A1.2 1.2 0 0 1 6 18.5V6.6a1.2 1.2 0 0 1 1.2-1.2z" fill="#FFFFFF"/>
      <path d="M13.6 5.4v2.7a.9.9 0 0 0 .9.9h2.7z" fill="#FECACA"/>
      <path d="M8.6 15.8c1.1-2.5 2.4-4.7 3.2-4.7.9 0 .9 2.6 2.8 3.6-1.4.4-4.2.9-6 1.1z" fill="none" stroke="#DC2626" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>
    </symbol>

    <symbol id="wsi-classic-markdown" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-notes-bg)"/>
      <path d="M1.5 7C1.5 3.96 3.96 1.5 7 1.5h10c3.04 0 5.5 2.46 5.5 5.5v1.2h-21V7z" fill="url(#wsg-notes-top)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(15,23,42,0.12)" stroke-width="0.75"/>
      <line x1="5.2" y1="11.6" x2="18.8" y2="11.6" stroke="#94A3B8" stroke-width="1.3" stroke-linecap="round"/>
      <line x1="5.2" y1="14.8" x2="18.8" y2="14.8" stroke="#94A3B8" stroke-width="1.3" stroke-linecap="round"/>
      <line x1="5.2" y1="18" x2="14.2" y2="18" stroke="#CBD5E1" stroke-width="1.3" stroke-linecap="round"/>
    </symbol>

    <symbol id="wsi-classic-code-py" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-py)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <path d="M11.9 5.6c-2.5 0-2.9 1.1-2.9 2.3v1.6h4.2v.6H7.6c-1.4 0-2.4 1-2.4 2.8 0 1.9.9 2.9 2.4 2.9h1.2v-1.7c0-1.4 1.1-2.5 2.5-2.5h3.2c1.1 0 1.9-.9 1.9-2V7.9c0-1.3-.9-2.3-4.5-2.3zm-1.6 1.2a.65.65 0 1 1 0 1.3.65.65 0 0 1 0-1.3z" fill="#FFFFFF"/>
      <path d="M12.1 18.4c2.5 0 2.9-1.1 2.9-2.3v-1.6h-4.2v-.6h5.6c1.4 0 2.4-1 2.4-2.8 0-1.9-.9-2.9-2.4-2.9h-1.2v1.7c0 1.4-1.1 2.5-2.5 2.5H9.5c-1.1 0-1.9.9-1.9 2v1.7c0 1.3.9 2.3 4.5 2.3zm1.6-1.2a.65.65 0 1 1 0-1.3.65.65 0 0 1 0 1.3z" fill="#FDE047"/>
    </symbol>

    <symbol id="wsi-classic-code-html" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-html)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <circle cx="12" cy="12" r="6" fill="none" stroke="#FFFFFF" stroke-width="1.4"/>
      <ellipse cx="12" cy="12" rx="2.8" ry="6" fill="none" stroke="#FFFFFF" stroke-width="1.2"/>
      <line x1="6.3" y1="12" x2="17.7" y2="12" stroke="#FFFFFF" stroke-width="1.2"/>
    </symbol>

    <symbol id="wsi-classic-code-json" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-json)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <path d="M9.6 6.8c-1.1 0-1.6.6-1.6 1.7v1.7c0 .8-.4 1.3-1.2 1.8.8.5 1.2 1 1.2 1.8v1.7c0 1.1.5 1.7 1.6 1.7" fill="none" stroke="#FFFFFF" stroke-width="1.65" stroke-linecap="round"/>
      <path d="M14.4 6.8c1.1 0 1.6.6 1.6 1.7v1.7c0 .8.4 1.3 1.2 1.8-.8.5-1.2 1-1.2 1.8v1.7c0 1.1-.5 1.7-1.6 1.7" fill="none" stroke="#FFFFFF" stroke-width="1.65" stroke-linecap="round"/>
      <circle cx="12" cy="12" r="1.2" fill="#E0E7FF"/>
    </symbol>

    <symbol id="wsi-classic-code" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-code)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.26)" stroke-width="0.75"/>
      <path d="M6.8 8.7l3.4 3.3-3.4 3.3" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="12.2" y1="15.3" x2="17.2" y2="15.3" stroke="#93C5FD" stroke-width="1.8" stroke-linecap="round"/>
    </symbol>

    <symbol id="wsi-classic-image" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-image)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <circle cx="8.6" cy="8.7" r="1.8" fill="#FDE68A"/>
      <path d="M5.4 17.4l4.1-4.6 2.9 3 2.3-2.3 3.9 3.9z" fill="#FFFFFF" fill-opacity="0.95"/>
    </symbol>

    <symbol id="wsi-classic-video" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-video)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <path d="M9 7.4c0-.77.84-1.25 1.5-.86l6.4 4.6c.6.4.6 1.32 0 1.72l-6.4 4.6c-.66.39-1.5-.09-1.5-.86V7.4z" fill="#FFFFFF"/>
    </symbol>

    <symbol id="wsi-classic-other" viewBox="0 0 24 24">
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#wsg-other)"/>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.75"/>
      <path d="M7.5 5.6h6l3.3 3.3v9.5a1.1 1.1 0 0 1-1.1 1.1H7.5a1.1 1.1 0 0 1-1.1-1.1V6.7a1.1 1.1 0 0 1 1.1-1.1z" fill="#FFFFFF"/>
      <path d="M13.5 5.6v2.5a.8.8 0 0 0 .8.8h2.5z" fill="#CBD5E1"/>
    </symbol>
  `;

  global.WSClassicFileIcons = { names: SQUIRCLE_ICONS, sprite };
})(window);
