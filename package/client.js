// Client 主控台（v0.3.0：唯一发射台、纯净跳转、拇指胶囊横跳与项目记忆全景）。
// 规则：零运行时依赖、单文件自包含；不在 render 中执行 Host 调用；副作用在事件处理器/effect 中；
// 只使用已核验的主题 token（见 static-check.mjs 白名单）；不替换 app root。

window.__ModuleLoader__.load({
  id: 'dsh-superagent-fleet',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const PANEL_ID = 'superagent-fleet';
    const API_BASE = 'api/superagent-fleet/';

    // ---- 已核验的 DSH 主题 Token（light / dark 自动自适应）----
    const T = {
      bgBase: 'var(--dsw-alias-bg-base)',
      bgLayer1: 'var(--dsw-alias-bg-layer-1)',
      bgLayer2: 'var(--dsw-alias-bg-layer-2)',
      bgPlatform: 'var(--dsw-alias-bg-module-platform)',
      bgMask: 'var(--dsw-alias-bg-mask-1)',
      cardFill: 'var(--dsw-alias-card-fill)',
      cardHover: 'var(--dsw-alias-card-fill-hover)',
      border1: 'var(--dsw-alias-border-l1)',
      border2: 'var(--dsw-alias-border-l2)',
      border3: 'var(--dsw-alias-border-l3)',
      borderSelected: 'var(--dsw-alias-border-selected)',
      label: 'var(--dsw-alias-label-primary)',
      label2: 'var(--dsw-alias-label-secondary)',
      label3: 'var(--dsw-alias-label-tertiary)',
      labelPrimaryFg: 'var(--dsw-alias-label-primary-foreground)',
      btnPrimary: 'var(--dsw-alias-button-primary-fill)',
      btnPrimaryHover: 'var(--dsw-alias-button-primary-hover)',
      btnElevated: 'var(--dsw-alias-button-elevated-fill)',
      hoverBg: 'var(--dsw-alias-interactive-bg-hover)',
      activeBg: 'var(--dsw-alias-interactive-bg-active)',
      dangerHover: 'var(--dsw-alias-interactive-bg-hover-danger)',
      brand: 'var(--dsw-alias-state-business-primary)',
      brandSoft: 'var(--dsw-alias-state-business-tertiary)',
      success: 'var(--dsw-alias-state-success-primary)',
      successSoft: 'var(--dsw-alias-state-success-tertiary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      warnLabel: 'var(--dsw-alias-state-warn-label)',
      warnSoft: 'var(--dsw-alias-state-warn-tertiary)',
      error: 'var(--dsw-alias-state-error-primary)',
      toastBg: 'var(--dsw-alias-toast-bg)',
      toastLabel: 'var(--dsw-alias-toast-label)',
    };

    const FLEET_CSS = `
      .fleet-page {
        box-sizing: border-box;
        width: 100%;
        max-width: 100%;
        height: 100%;
        min-height: 100%;
        padding: clamp(14px, 3vw, 26px) clamp(14px, 3vw, 30px) 48px;
        padding-left: max(clamp(14px, 3vw, 30px), var(--dsh-frame-leading-clearance, 0px));
        color: ${T.label};
        background: ${T.bgBase};
        overflow-y: auto;
        overflow-x: clip;
        overscroll-behavior-x: contain;
        font-family: inherit;
        -webkit-font-smoothing: antialiased;
      }
      .fleet-inner {
        width: 100%;
        max-width: 920px;
        min-width: 0;
        margin: 0 auto;
        box-sizing: border-box;
      }
      .fleet-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        margin-bottom: 12px;
      }
      .fleet-brand {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }
      .fleet-brand-icon {
        width: 30px;
        height: 30px;
        border-radius: 8px;
        background: ${T.bgPlatform};
        border: 1px solid ${T.border2};
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: ${T.label};
        flex-shrink: 0;
      }
      .fleet-h1 {
        font-size: 19px;
        font-weight: 600;
        line-height: 1.3;
        margin: 0;
        letter-spacing: -0.01em;
      }
      .fleet-h2 {
        font-size: 14px;
        font-weight: 600;
        line-height: 1.4;
        margin: 20px 0 10px;
        color: ${T.label};
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .fleet-sub {
        color: ${T.label2};
        font-size: 13px;
        line-height: 1.55;
        margin: 0;
      }
      .fleet-muted {
        color: ${T.label3};
        font-size: 12px;
        line-height: 1.5;
      }
      .fleet-tabs {
        display: flex;
        align-items: flex-end;
        gap: 20px;
        border-bottom: 1px solid ${T.border2};
        margin-bottom: 16px;
        max-width: 100%;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        scrollbar-width: none;
      }
      .fleet-tabs::-webkit-scrollbar { display: none; }
      .fleet-tab {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 0;
        padding: 8px 2px 10px;
        background: transparent;
        color: ${T.label3};
        font: inherit;
        font-size: 13.5px;
        font-weight: 500;
        line-height: 20px;
        cursor: pointer;
        white-space: nowrap;
        transition: color 0.15s ease;
      }
      .fleet-tab:hover { color: ${T.label}; }
      .fleet-tab[data-active='true'] { color: ${T.label}; font-weight: 600; }
      .fleet-tab[data-active='true']::after {
        content: '';
        position: absolute;
        left: 0; right: 0; bottom: -1px;
        height: 2px;
        border-radius: 2px 2px 0 0;
        background: ${T.label};
      }
      .fleet-tab:focus-visible,
      .fleet-btn:focus-visible,
      .fleet-input:focus-visible,
      .fleet-select:focus-visible,
      .fleet-textarea:focus-visible,
      .fleet-target-pill:focus-visible {
        outline: 2px solid ${T.brand};
        outline-offset: 2px;
      }
      .fleet-card {
        background: ${T.cardFill};
        border: 1px solid ${T.border2};
        border-radius: 12px;
        padding: 13px 15px;
        margin-bottom: 10px;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }
      .fleet-card-interactive { cursor: pointer; }
      .fleet-card-interactive:hover { background: ${T.cardHover}; border-color: ${T.border3}; }
      .fleet-card-warn { border-left: 3px solid ${T.warn}; }
      .fleet-card-success { border-left: 3px solid ${T.success}; }
      .fleet-card-brand { border-left: 3px solid ${T.brand}; }
      .fleet-launcher {
        background: ${T.bgPlatform};
        border: 1px solid ${T.border2};
        border-radius: 14px;
        padding: 14px 16px;
        margin-bottom: 16px;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
      }
      .fleet-scroll-row {
        display: flex;
        align-items: center;
        gap: 6px;
        max-width: 100%;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        scrollbar-width: none;
        padding-bottom: 2px;
      }
      .fleet-scroll-row::-webkit-scrollbar { display: none; }
      .fleet-target-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-height: 30px;
        padding: 4px 11px;
        border-radius: 999px;
        border: 1px solid ${T.border2};
        background: ${T.bgLayer1};
        color: ${T.label2};
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
      }
      .fleet-target-pill:hover { background: ${T.hoverBg}; color: ${T.label}; border-color: ${T.border3}; }
      .fleet-target-pill[data-active='true'] {
        background: ${T.brandSoft};
        border-color: ${T.borderSelected};
        color: ${T.brand};
        font-weight: 600;
      }
      .fleet-panorama-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }
      @media (max-width: 680px) {
        .fleet-panorama-grid { grid-template-columns: 1fr; }
      }
      .fleet-row {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        min-width: 0;
      }
      .fleet-between {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        min-width: 0;
      }
      .fleet-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 32px;
        max-width: 100%;
        padding: 5px 12px;
        border-radius: 8px;
        border: 1px solid ${T.border2};
        color: ${T.label};
        background: ${T.btnElevated};
        cursor: pointer;
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        line-height: 1.2;
        white-space: nowrap;
        box-sizing: border-box;
        transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
      }
      .fleet-btn:hover:not(:disabled) { background: ${T.hoverBg}; border-color: ${T.border3}; }
      .fleet-btn-primary {
        background: ${T.btnPrimary};
        color: ${T.labelPrimaryFg};
        border-color: transparent;
      }
      .fleet-btn-primary:hover:not(:disabled) { background: ${T.btnPrimaryHover}; border-color: transparent; }
      .fleet-btn-danger { background: transparent; color: ${T.error}; border-color: ${T.border2}; }
      .fleet-btn-danger:hover:not(:disabled) { background: ${T.dangerHover}; border-color: ${T.error}; }
      .fleet-btn-ghost { background: transparent; border-color: transparent; color: ${T.label2}; }
      .fleet-btn-ghost:hover:not(:disabled) { background: ${T.hoverBg}; color: ${T.label}; border-color: transparent; }
      .fleet-btn-sm { min-height: 28px; padding: 4px 10px; font-size: 12px; }
      .fleet-btn:disabled { opacity: 0.48; cursor: not-allowed; }
      .fleet-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-weight: 500;
        line-height: 18px;
        padding: 1px 8px;
        border-radius: 999px;
        background: ${T.bgPlatform};
        color: ${T.label2};
        border: 1px solid ${T.border1};
        white-space: nowrap;
      }
      .fleet-chip-active { background: ${T.successSoft}; color: ${T.success}; border-color: transparent; }
      .fleet-chip-info { background: ${T.brandSoft}; color: ${T.brand}; border-color: transparent; }
      .fleet-chip-warn { background: ${T.warnSoft}; color: ${T.warnLabel}; border-color: transparent; }
      .fleet-chip-error { background: ${T.dangerHover}; color: ${T.error}; border-color: transparent; }
      .fleet-pill-group {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
        max-width: 100%;
        padding: 3px;
        border-radius: 10px;
        background: ${T.bgPlatform};
        border: 1px solid ${T.border1};
        box-sizing: border-box;
      }
      .fleet-pill {
        border: 0;
        background: transparent;
        color: ${T.label2};
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        padding: 4px 10px;
        border-radius: 7px;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 0.14s ease, color 0.14s ease;
      }
      .fleet-pill:hover { color: ${T.label}; }
      .fleet-pill[data-active='true'] {
        background: ${T.bgLayer1};
        color: ${T.label};
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
      }
      .fleet-input, .fleet-select {
        min-height: 34px;
        padding: 6px 10px;
        border-radius: 8px;
        font: inherit;
        font-size: 13px;
        border: 1px solid ${T.border2};
        color: ${T.label};
        background: ${T.bgBase};
        width: 100%;
        box-sizing: border-box;
      }
      .fleet-textarea {
        min-height: 68px;
        padding: 9px 11px;
        border-radius: 10px;
        font: inherit;
        font-size: 13.5px;
        line-height: 1.5;
        border: 1px solid ${T.border2};
        color: ${T.label};
        background: ${T.bgBase};
        width: 100%;
        box-sizing: border-box;
        resize: vertical;
      }
      .fleet-pre {
        margin: 0;
        overflow: auto;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: 12.5px;
        line-height: 1.5;
      }
      .fleet-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; overflow-wrap: anywhere; }
      .fleet-banner {
        border: 1px solid ${T.border2};
        border-left: 3px solid ${T.error};
        border-radius: 10px;
        padding: 10px 14px;
        margin-bottom: 12px;
        font-size: 13px;
        line-height: 1.5;
        color: ${T.label};
        background: ${T.cardFill};
        overflow-wrap: anywhere;
      }
      .fleet-banner-warn { border-left-color: ${T.warn}; background: ${T.warnSoft}; }
      .fleet-banner-ok { border-left-color: ${T.success}; background: ${T.successSoft}; }
      .fleet-list-group {
        border: 1px solid ${T.border2};
        border-radius: 12px;
        background: ${T.cardFill};
        max-width: 100%;
        box-sizing: border-box;
        overflow: hidden;
      }
      .fleet-ws-row {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 10px 14px;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
        border-bottom: 1px solid ${T.border1};
      }
      .fleet-ws-row:last-child { border-bottom: none; }
      .fleet-ws-row:hover { background: ${T.cardHover}; }
      .fleet-ws-row[data-selected='true'] { background: ${T.brandSoft}; }
      .fleet-ws-main { flex: 1; min-width: 0; }
      .fleet-ws-path {
        font-size: 12px;
        color: ${T.label3};
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        margin-top: 2px;
      }
      .fleet-batch-bar, .fleet-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        margin-bottom: 12px;
      }
      .fleet-batch-bar {
        padding: 8px 12px;
        border-radius: 10px;
        background: ${T.bgPlatform};
        border: 1px solid ${T.border2};
      }
      .fleet-setting-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
        padding: 12px 0;
        border-bottom: 1px solid ${T.border1};
      }
      .fleet-setting-row > div { min-width: 0; }
      .fleet-setting-row:first-child { padding-top: 2px; }
      .fleet-setting-row:last-child { border-bottom: none; padding-bottom: 2px; }
      .fleet-switch { position: relative; display: inline-flex; align-items: center; flex-shrink: 0; cursor: pointer; }
      .fleet-switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
      .fleet-switch-track {
        width: 38px; height: 22px; border-radius: 999px;
        background: ${T.border3}; position: relative; transition: background-color 0.16s ease;
      }
      .fleet-switch input:checked + .fleet-switch-track { background: ${T.brand}; }
      .fleet-switch-thumb {
        position: absolute; top: 2px; left: 2px; width: 18px; height: 18px;
        border-radius: 50%; background: ${T.bgLayer1};
        box-shadow: 0 1px 2px rgba(0,0,0,0.2); transition: transform 0.16s ease;
      }
      .fleet-switch input:checked + .fleet-switch-track .fleet-switch-thumb { transform: translateX(16px); }
      .fleet-kv-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; }
      @media (max-width: 600px) { .fleet-kv-grid { grid-template-columns: 1fr; } }
      .fleet-kv-item { min-width: 0; }
      .fleet-kv-label { font-size: 11.5px; color: ${T.label3}; margin-bottom: 2px; }
      .fleet-kv-val { font-size: 13px; color: ${T.label}; overflow-wrap: anywhere; }
      .fleet-overlay {
        position: fixed; inset: 0; background: ${T.bgMask}; backdrop-filter: blur(4px);
        z-index: 120; display: flex; align-items: center; justify-content: center; padding: 20px;
      }
      .fleet-dialog {
        width: min(620px, 94vw); max-height: 84vh; display: flex; flex-direction: column;
        background: ${T.bgLayer1}; border: 1px solid ${T.border2}; border-radius: 14px;
        box-shadow: 0 18px 48px rgba(0,0,0,0.24); overflow: hidden;
      }
      .fleet-dialog-sm { width: min(500px, 94vw); }
      .fleet-dialog-head {
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        padding: 16px 20px 12px; border-bottom: 1px solid ${T.border1};
      }
      .fleet-dialog-title { font-size: 16px; font-weight: 600; margin: 0; }
      .fleet-dialog-body { padding: 16px 20px; overflow-y: auto; min-height: 0; }
      .fleet-dialog-foot {
        display: flex; align-items: center; justify-content: flex-end; gap: 8px;
        padding: 12px 20px 16px; border-top: 1px solid ${T.border1}; background: ${T.bgLayer2};
      }
      .fleet-toast {
        position: fixed; right: 20px; bottom: 20px; z-index: 160;
        max-width: min(440px, calc(100vw - 40px)); display: flex; align-items: center; gap: 10px;
        padding: 10px 14px; border-radius: 10px; background: ${T.toastBg}; color: ${T.toastLabel};
        font-size: 13px; line-height: 1.4; box-shadow: 0 10px 28px rgba(0,0,0,0.24);
      }
      .fleet-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; display: inline-block; }
      .fleet-question-box {
        margin-top: 8px; padding: 8px 10px; border-radius: 8px;
        background: ${T.bgBase}; border: 1px solid ${T.border1}; font-size: 13px; line-height: 1.5; color: ${T.label};
      }
      .fleet-empty-box {
        padding: 16px; border-radius: 12px; border: 1px dashed ${T.border2};
        text-align: center; color: ${T.label3}; font-size: 13px;
      }
      .fleet-route-preview {
        margin-top: 8px;
        padding: 7px 10px;
        border-radius: 8px;
        background: ${T.bgBase};
        border: 1px solid ${T.border1};
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 12.5px;
        color: ${T.label2};
      }
      .fleet-route-chip-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 9px;
        border-radius: 999px;
        border: 1px solid ${T.border2};
        background: ${T.bgLayer1};
        color: ${T.label};
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 0.14s ease, border-color 0.14s ease;
      }
      .fleet-route-chip-btn:hover { background: ${T.hoverBg}; border-color: ${T.borderSelected}; }
      .fleet-model-picker-btn {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        min-width: 0;
        max-width: 100%;
        min-height: 36px;
        padding: 6px 10px;
        border-radius: 9px;
        border: 1px solid ${T.border2};
        background: ${T.bgBase};
        color: ${T.label};
        font: inherit;
        font-size: 12.5px;
        cursor: pointer;
        text-align: left;
        box-sizing: border-box;
        overflow: hidden;
        transition: border-color 0.14s ease, background-color 0.14s ease;
      }
      .fleet-model-picker-btn:hover:not(:disabled) { border-color: ${T.borderSelected}; background: ${T.hoverBg}; }
      .fleet-model-picker-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      .fleet-mp-provider-tag {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 5px;
        background: ${T.bgPlatform};
        border: 1px solid ${T.border1};
        color: ${T.label3};
        font-size: 11px;
        font-weight: 500;
        flex-shrink: 0;
      }
      .fleet-mp-effort-pill {
        display: inline-flex;
        align-items: center;
        padding: 1px 7px;
        border-radius: 999px;
        background: ${T.brandSoft};
        color: ${T.brand};
        font-size: 11px;
        font-weight: 500;
        flex-shrink: 0;
      }
      .fleet-mp-list {
        max-height: 340px;
        overflow-y: auto;
        border: 1px solid ${T.border1};
        border-radius: 10px;
        background: ${T.bgBase};
      }
      .fleet-mp-group-hd {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 12px;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.03em;
        color: ${T.label3};
        background: ${T.bgPlatform};
        border-bottom: 1px solid ${T.border1};
        position: sticky;
        top: 0;
        z-index: 1;
      }
      .fleet-mp-item {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 12px;
        border-bottom: 1px solid ${T.border1};
        cursor: pointer;
        transition: background-color 0.12s ease;
      }
      .fleet-mp-item:last-child { border-bottom: none; }
      .fleet-mp-item:hover { background: ${T.hoverBg}; }
      .fleet-mp-item[data-selected='true'] { background: ${T.brandSoft}; }
      .fleet-effort-bar {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
        margin-top: 2px;
      }
      .fleet-effort-chip {
        padding: 2px 9px;
        border-radius: 999px;
        border: 1px solid ${T.border2};
        background: ${T.bgLayer1};
        color: ${T.label2};
        font: inherit;
        font-size: 11.5px;
        cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      }
      .fleet-effort-chip:hover { border-color: ${T.border3}; color: ${T.label}; }
      .fleet-effort-chip[data-active='true'] {
        background: ${T.btnPrimary};
        color: ${T.labelPrimaryFg};
        border-color: transparent;
      }
      .fleet-routing-top-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
        margin-bottom: 14px;
      }
      @media (max-width: 680px) {
        .fleet-routing-top-grid { grid-template-columns: 1fr; }
      }
      .fleet-routing-box {
        padding: 11px 12px;
        border-radius: 10px;
        background: ${T.bgPlatform};
        border: 1px solid ${T.border1};
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
        overflow: hidden;
        overflow-wrap: anywhere;
      }
      .fleet-profile-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
        margin-bottom: 14px;
      }
      @media (max-width: 680px) {
        .fleet-profile-grid { grid-template-columns: 1fr; }
      }
      .fleet-profile-card {
        display: flex;
        flex-direction: column;
        gap: 9px;
        padding: 13px 14px;
        border-radius: 12px;
        border: 1px solid ${T.border2};
        background: ${T.cardFill};
        transition: border-color 0.15s ease, background-color 0.15s ease;
        min-width: 0;
        max-width: 100%;
        box-sizing: border-box;
        overflow: hidden;
      }
      .fleet-profile-card:hover { border-color: ${T.border3}; }
      .fleet-profile-card[data-default='true'] {
        border-color: ${T.borderSelected};
        background: ${T.bgLayer1};
      }
      .fleet-profile-card[data-empty='true'] {
        border-style: dashed;
        background: ${T.bgPlatform};
      }
      .fleet-profile-model-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        min-width: 0;
        max-width: 100%;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid ${T.border1};
        background: ${T.bgBase};
        color: ${T.label};
        font: inherit;
        font-size: 12px;
        cursor: pointer;
        text-align: left;
        box-sizing: border-box;
        overflow: hidden;
        transition: border-color 0.14s ease, background-color 0.14s ease;
      }
      .fleet-profile-model-bar:hover { border-color: ${T.borderSelected}; background: ${T.hoverBg}; }
      .fleet-profile-desc {
        font-size: 12px;
        line-height: 1.48;
        color: ${T.label2};
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        min-height: 34px;
      }
      .fleet-profile-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding-top: 6px;
        border-top: 1px solid ${T.border1};
      }
      .fleet-tpl-section { margin-bottom: 10px; }
      .fleet-tpl-section-title {
        font-size: 11px;
        font-weight: 600;
        color: ${T.label3};
        margin-bottom: 6px;
        letter-spacing: 0.02em;
      }
      .fleet-tpl-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 7px;
      }
      @media (max-width: 520px) {
        .fleet-tpl-grid { grid-template-columns: 1fr; }
      }
      .fleet-tpl-btn {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 9px;
        border: 1px solid ${T.border2};
        background: ${T.bgBase};
        color: ${T.label};
        font: inherit;
        cursor: pointer;
        text-align: left;
        transition: border-color 0.14s ease, background-color 0.14s ease;
      }
      .fleet-tpl-btn:hover { border-color: ${T.borderSelected}; background: ${T.hoverBg}; }
      .fleet-tpl-btn[data-active='true'] { border-color: ${T.borderSelected}; background: ${T.brandSoft}; }
      .fleet-icon-row {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .fleet-icon-opt {
        width: 32px;
        height: 32px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 8px;
        border: 1px solid ${T.border2};
        background: ${T.bgBase};
        font-size: 15px;
        cursor: pointer;
        transition: border-color 0.12s ease, background-color 0.12s ease;
      }
      .fleet-icon-opt:hover { border-color: ${T.border3}; background: ${T.hoverBg}; }
      .fleet-icon-opt[data-active='true'] { border-color: ${T.borderSelected}; background: ${T.brandSoft}; }
      .fleet-priority-strip {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        padding: 7px 10px;
        border-radius: 8px;
        background: ${T.bgPlatform};
        border: 1px solid ${T.border1};
        font-size: 11.5px;
        color: ${T.label2};
        margin-bottom: 14px;
      }
      .fleet-model-popover-wrap { position: relative; display: inline-flex; }
      .fleet-model-popover {
        position: absolute;
        left: 0;
        bottom: calc(100% + 6px);
        z-index: 40;
        width: min(280px, 86vw);
        max-width: min(320px, 86vw);
        border-radius: 12px;
        border: 1px solid ${T.border2};
        background: ${T.bgLayer1};
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.22);
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .fleet-model-pop-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        padding: 7px 9px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: transparent;
        color: ${T.label};
        font: inherit;
        font-size: 12.5px;
        text-align: left;
        cursor: pointer;
        transition: background-color 0.12s ease, border-color 0.12s ease;
      }
      .fleet-model-pop-item:hover { background: ${T.hoverBg}; }
      .fleet-model-pop-item[data-active='true'] {
        background: ${T.brandSoft};
        border-color: ${T.borderSelected};
        color: ${T.brand};
      }
      .fleet-test-card {
        margin-bottom: 12px;
        padding: 10px 12px;
        border-radius: 10px;
        background: ${T.bgPlatform};
        border: 1px solid ${T.border2};
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 12.5px;
      }
      .fleet-chip-btn {
        cursor: pointer;
        font: inherit;
        transition: border-color 0.14s ease, background-color 0.14s ease;
      }
      .fleet-chip-btn:hover { border-color: ${T.warn}; }
      .fleet-todo-btn {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        text-align: left;
        padding: 4px 7px;
        border-radius: 7px;
        border: 1px solid transparent;
        background: transparent;
        color: ${T.warnLabel};
        font: inherit;
        font-size: 12px;
        line-height: 1.45;
        cursor: pointer;
        transition: background-color 0.14s ease, border-color 0.14s ease;
      }
      .fleet-todo-btn:hover { background: ${T.warnSoft}; border-color: ${T.border2}; }
      .fleet-todo-hint {
        opacity: 0;
        font-size: 11px;
        color: ${T.label3};
        white-space: nowrap;
        flex-shrink: 0;
        transition: opacity 0.14s ease;
      }
      .fleet-todo-btn:hover .fleet-todo-hint,
      .fleet-todo-btn:focus-visible .fleet-todo-hint { opacity: 1; }
      .fleet-header-utils {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .fleet-header-ws-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        max-width: 180px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 2px 8px;
        border-radius: 999px;
        border: 1px solid ${T.border1};
        background: ${T.bgPlatform};
        color: ${T.label2};
        font-size: 11.5px;
        font-weight: 500;
        line-height: 18px;
      }
      .fleet-reminder-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        margin-bottom: 12px;
        padding: 9px 12px;
        border-radius: 10px;
        background: ${T.warnSoft};
        border: 1px solid ${T.borderSelected};
        font-size: 12.5px;
      }
      .fleet-reminder-bar[data-kind='delegation'] {
        background: ${T.brandSoft};
      }
      .fleet-reminder-bar-main {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1 1 260px;
      }
      .fleet-reminder-bar-text {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: ${T.label};
        font-weight: 500;
      }
      .fleet-reminder-bar-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        flex-shrink: 0;
      }
      .fleet-float-notice {
        position: fixed;
        top: 16px;
        right: 16px;
        z-index: 9999;
        width: min(340px, calc(100vw - 32px));
        max-width: calc(100vw - 32px);
        padding: 12px 14px;
        border-radius: 12px;
        background: ${T.bgLayer1};
        border: 1px solid ${T.borderSelected};
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24);
        display: flex;
        flex-direction: column;
        gap: 6px;
        color: ${T.label};
        font-size: 12.5px;
      }
      .fleet-float-notice-hd {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
      }
      .fleet-float-notice-title {
        font-weight: 600;
        font-size: 13px;
        line-height: 1.35;
      }
      .fleet-float-notice-body {
        color: ${T.label2};
        font-size: 12px;
        line-height: 1.45;
      }
      .fleet-float-notice-close {
        border: 0;
        background: transparent;
        color: ${T.label3};
        cursor: pointer;
        font-size: 15px;
        line-height: 1;
        padding: 0 2px;
      }
      .fleet-float-notice-close:hover { color: ${T.label}; }
      .fleet-header-ws-sandbox {
        border-color: ${T.warn};
        background: ${T.warnSoft};
        color: ${T.warnLabel};
      }
      .fleet-header-home-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 8px;
        border-radius: 7px;
        border: 1px solid ${T.border2};
        background: ${T.btnElevated};
        color: ${T.label};
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 0.14s ease, border-color 0.14s ease;
      }
      .fleet-header-home-btn:hover { background: ${T.hoverBg}; border-color: ${T.border3}; }
      .fleet-header-attn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 16px;
        height: 16px;
        padding: 0 4px;
        border-radius: 999px;
        background: ${T.warn};
        color: ${T.labelPrimaryFg};
        font-size: 10.5px;
        font-weight: 600;
        line-height: 1;
      }
      .fleet-landing-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        padding: 6px 10px;
        margin-bottom: 4px;
        border-radius: 9px;
        border: 1px solid ${T.border2};
        border-left: 3px solid ${T.brand};
        background: ${T.bgPlatform};
        font-size: 12.5px;
        color: ${T.label};
      }
      .fleet-landing-banner-sandbox { border-left-color: ${T.warn}; }
      .fleet-settings-view {
        min-width: 0;
        max-width: 100%;
        padding-bottom: 76px;
        box-sizing: border-box;
      }
      .fleet-sticky-save-bar {
        position: sticky;
        bottom: 12px;
        z-index: 20;
        margin-top: 16px;
        padding: 10px 14px;
        border-radius: 12px;
        background: ${T.bgLayer1};
        border: 1px solid ${T.borderSelected};
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.2);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        box-sizing: border-box;
        max-width: 100%;
      }
      .fleet-custom-collapse-btn {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        min-width: 0;
        padding: 6px 8px;
        border-radius: 7px;
        border: 1px solid ${T.border1};
        background: ${T.bgBase};
        color: ${T.label};
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        text-align: left;
        cursor: pointer;
        box-sizing: border-box;
        transition: background-color 0.14s ease, border-color 0.14s ease;
      }
      .fleet-custom-collapse-btn:hover { background: ${T.hoverBg}; border-color: ${T.border2}; }
      @media (max-width: 600px) {
        .fleet-setting-row { flex-wrap: wrap; gap: 10px; }
        .fleet-ws-row { flex-wrap: wrap; }
        .fleet-sticky-save-bar { bottom: 8px; padding: 10px 12px; }
        .fleet-sticky-save-bar .fleet-row { width: 100%; justify-content: flex-end; }
        .fleet-pill { white-space: normal; text-align: center; }
        .fleet-btn { white-space: normal; text-align: center; }
        .fleet-header-ws-badge { max-width: 130px; }
      }
    `;

    // ---- 工作区元数据缓存 & 最近智能路由落点（供会话顶栏与 6 秒落地条使用）----
    let bootHomeApplied = false;
    const workspaceMetaCache = new Map();
    const metaListeners = new Set();
    let metaFetchedAt = 0;
    let metaInFlight = null;

    function notifyMetaListeners() {
      for (const fn of metaListeners) {
        try { fn(); } catch { /* ignore */ }
      }
    }

    function syncWorkspaceMetaCache(homeData, routerData) {
      let changed = false;
      const upsert = (rawPath, meta) => {
        const key = normalizePath(rawPath);
        if (!key) return;
        const prev = workspaceMetaCache.get(key);
        if (!prev || prev.id !== meta.id || prev.title !== meta.title || prev.isSandbox !== meta.isSandbox || prev.isAssistant !== meta.isAssistant || prev.isMain !== meta.isMain) {
          workspaceMetaCache.set(key, meta);
          changed = true;
        }
      };
      const ctrl = homeData?.controlRoot || routerData?.controlRoot;
      if (ctrl) {
        upsert(ctrl, { id: routerData?.workspaceId ?? homeData?.router?.workspaceId ?? null, title: 'superagent-fleet', isSandbox: false, isMain: true });
      }
      if (homeData?.sandboxWorkspacePath) {
        upsert(homeData.sandboxWorkspacePath, { id: 'sandbox', title: 'fleet-sandbox', isSandbox: true, isAssistant: false, isMain: false });
      }
      if (homeData?.assistantWorkspacePath) {
        upsert(homeData.assistantWorkspacePath, {
          id: homeData.assistantWorkspaceId ?? 'assistant',
          title: '个人助理',
          isSandbox: false,
          isAssistant: true,
          isMain: false,
        });
      }
      for (const p of homeData?.projects ?? []) {
        if (p?.path) upsert(p.path, { id: p.id, title: p.title || baseNameOfPathClient(p.path), isSandbox: false, isAssistant: false, isMain: false });
      }
      if (changed) notifyMetaListeners();
    }

    function ensureWorkspaceMetaLoaded() {
      if (Date.now() - metaFetchedAt < 30_000 && workspaceMetaCache.size > 0) return Promise.resolve();
      if (metaInFlight) return metaInFlight;
      metaInFlight = Promise.all([
        api('home').catch(() => null),
        api('router').catch(() => null),
      ]).then(([hData, rData]) => {
        metaFetchedAt = Date.now();
        syncWorkspaceMetaCache(hData, rData);
      }).finally(() => {
        metaInFlight = null;
      });
      return metaInFlight;
    }

    let lastRoutedJump = null;
    let lastRoutedTimer = null;
    const routedJumpListeners = new Set();

    function notifyRoutedJump() {
      for (const fn of routedJumpListeners) {
        try { fn(); } catch { /* ignore */ }
      }
    }

    function recordRoutedJump(jump) {
      if (lastRoutedTimer) {
        clearTimeout(lastRoutedTimer);
        lastRoutedTimer = null;
      }
      if (!jump) {
        lastRoutedJump = null;
        notifyRoutedJump();
        return;
      }
      lastRoutedJump = { ...jump, at: Date.now() };
      notifyRoutedJump();
      lastRoutedTimer = setTimeout(() => {
        lastRoutedJump = null;
        lastRoutedTimer = null;
        notifyRoutedJump();
      }, 6000);
    }

    function clearRoutedJump() {
      recordRoutedJump(null);
    }

    // ---- 浏览器原生桌面通知 + 页内右上角浮层卡 + 轻提示音 + 标签页未读标题徽标（零依赖）----
    const SEEN_NOTIF_STORAGE_KEY = 'fleet_seen_notif_ids_v1';
    const seenNotifMemory = new Set();
    let notifBootSeeded = false;
    let baseDocTitle = null;
    let activeFloatingNotice = null;
    let floatingNoticeTimer = null;
    const floatingNoticeListeners = new Set();

    function emitFloatingNotice(item) {
      if (floatingNoticeTimer) {
        clearTimeout(floatingNoticeTimer);
        floatingNoticeTimer = null;
      }
      activeFloatingNotice = item || null;
      for (const fn of floatingNoticeListeners) {
        try { fn(activeFloatingNotice); } catch { /* ignore */ }
      }
      if (activeFloatingNotice) {
        floatingNoticeTimer = setTimeout(() => {
          activeFloatingNotice = null;
          floatingNoticeTimer = null;
          for (const fn of floatingNoticeListeners) {
            try { fn(null); } catch { /* ignore */ }
          }
        }, 9000);
      }
    }

    function playNotificationChime() {
      if (typeof window === 'undefined') return;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      try {
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        const freqs = [659.25, 880]; // 柔和双音 E5 -> A5
        freqs.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + i * 0.09);
          gain.gain.setValueAtTime(0.0001, now + i * 0.09);
          gain.gain.exponentialRampToValueAtTime(0.06, now + i * 0.09 + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.22);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + i * 0.09);
          osc.stop(now + i * 0.09 + 0.24);
        });
        setTimeout(() => { try { ctx.close(); } catch { /* ignore */ } }, 600);
      } catch { /* 浏览器自动播放策略阻止时静默忽略 */ }
    }

    function getBrowserNotificationPermission() {
      if (typeof window === 'undefined') return 'unsupported';
      if (window.isSecureContext === false) return 'insecure';
      if (typeof window.Notification === 'undefined') return 'unsupported';
      return window.Notification.permission || 'default';
    }

    function readSeenNotifIds() {
      const set = new Set(seenNotifMemory);
      try {
        const raw = window.localStorage?.getItem(SEEN_NOTIF_STORAGE_KEY);
        if (raw) {
          for (const id of JSON.parse(raw)) {
            if (typeof id === 'string') set.add(id);
          }
        }
      } catch { /* ignore storage errors */ }
      return set;
    }

    function markNotifIdsSeen(ids) {
      for (const id of ids) {
        if (typeof id === 'string' && id) seenNotifMemory.add(id);
      }
      try {
        const merged = [...readSeenNotifIds()].slice(-120);
        window.localStorage?.setItem(SEEN_NOTIF_STORAGE_KEY, JSON.stringify(merged));
      } catch { /* ignore storage errors */ }
    }

    function syncDocumentTitleBadge(count) {
      if (typeof document === 'undefined') return;
      const cur = String(document.title ?? '');
      if (baseDocTitle === null) {
        baseDocTitle = cur.replace(/^\(\d+\)\s+/, '') || 'DeepSeek Harness';
      } else if (!/^\(\d+\)\s+/.test(cur) && cur) {
        baseDocTitle = cur;
      }
      const next = count > 0 ? `(${count}) ${baseDocTitle}` : baseDocTitle;
      if (document.title !== next) {
        document.title = next;
      }
    }

    function openNotificationTarget(item, { assistantWorkspaceId = null, showMessage = null } = {}) {
      if (!item) return;
      const act = item.action ?? {};
      api('assistant/notifications/action', { method: 'POST', body: { id: item.id, action: 'read' } }).catch(() => {});
      if (act.type === 'open_session' && act.sessionId) {
        navigateToSession(act.sessionId, {
          workspaceId: act.workspaceId || null,
          workspaceName: act.workspaceName || '',
          title: act.title || item.title,
        }, showMessage);
        return;
      }
      if (act.type === 'assistant_draft' && assistantWorkspaceId) {
        navigateToWorkspaceBlank(assistantWorkspaceId, act.prompt || '', showMessage);
        return;
      }
      openFleetHome();
    }

    function syncBrowserNotifications(notifications, { browserEnabled = true, soundEnabled = true, assistantWorkspaceId = null, showMessage = null } = {}) {
      const list = Array.isArray(notifications) ? notifications.filter((n) => n && n.id && !n.dismissedAt && n.kind !== 'test') : [];
      const seen = readSeenNotifIds();
      if (!notifBootSeeded) {
        notifBootSeeded = true;
        markNotifIdsSeen(list.map((n) => n.id));
        return;
      }
      const fresh = list.filter((n) => !seen.has(n.id));
      if (fresh.length === 0) return;
      markNotifIdsSeen(fresh.map((n) => n.id));

      const top = fresh[0];
      emitFloatingNotice({ ...top, _assistantWorkspaceId: assistantWorkspaceId });
      if (soundEnabled !== false) playNotificationChime();

      if (!browserEnabled || getBrowserNotificationPermission() !== 'granted') return;
      for (const item of fresh.slice(0, 3)) {
        try {
          const n = new window.Notification(item.title || 'DSH轻舰队', {
            body: item.body || '',
            tag: item.fingerprint || item.id,
          });
          n.onclick = () => {
            try { window.focus(); } catch { /* ignore */ }
            openNotificationTarget(item, { assistantWorkspaceId, showMessage });
            try { n.close(); } catch { /* ignore */ }
          };
        } catch { /* ignore unsupported OS notification errors */ }
      }
    }

    function FloatingNoticeOverlay({ t, showMessage }) {
      const [item, setItem] = React.useState(() => activeFloatingNotice);
      React.useEffect(() => {
        const listener = (next) => setItem(next);
        floatingNoticeListeners.add(listener);
        return () => floatingNoticeListeners.delete(listener);
      }, []);
      if (!item) return null;
      const canOpen = item.action && (item.action.type === 'open_session' || item.action.type === 'assistant_draft');
      return h('div', {
        className: 'fleet-float-notice',
        role: 'status',
        'data-testid': 'fleet-floating-notice',
      }, [
        h('div', { key: 'hd', className: 'fleet-float-notice-hd' }, [
          h('div', { key: 't', className: 'fleet-float-notice-title' }, item.title),
          h('button', {
            key: 'x',
            type: 'button',
            className: 'fleet-float-notice-close',
            'aria-label': t('dismiss'),
            onClick: () => emitFloatingNotice(null),
          }, '×'),
        ]),
        item.body ? h('div', { key: 'b', className: 'fleet-float-notice-body' }, item.body) : null,
        canOpen ? h('div', { key: 'acts', className: 'fleet-row', style: { justifyContent: 'flex-end', marginTop: 2 } }, [
          h(Button, {
            key: 'open',
            small: true,
            primary: true,
            onClick: () => {
              const cur = item;
              emitFloatingNotice(null);
              openNotificationTarget(cur, { assistantWorkspaceId: cur._assistantWorkspaceId ?? null, showMessage });
            },
          }, item.action.type === 'open_session' ? t('reminderOpenSessionBtn') : t('reminderOpenAssistantBtn')),
        ]) : null,
      ]);
    }

    // ---- 实时智能路由预览（与后端 resolveSmartRoute 1:1 对齐，0 Token 同步计算）----
    function normSlugClient(value) {
      return String(value ?? '').toLowerCase().replace(/[\s_-]+/g, '');
    }

    function escapeRegexClient(s) {
      return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function baseNameOfPathClient(p) {
      return String(p ?? '').replace(/[/\\]+$/, '').split(/[/\\]/).pop() || '';
    }

    function workspaceCandidateNamesClient(w) {
      const aliases = Array.isArray(w?.routingAliases) ? w.routingAliases : [];
      return [w?.title, baseNameOfPathClient(w?.path), ...aliases]
        .filter((n) => typeof n === 'string' && n.trim().length > 0);
    }

    function detectPureNavigationIntentClient(text, matchedNames) {
      let rest = String(text ?? '').trim();
      if (!rest) return true;
      rest = rest.replace(/^(我想去|我要去|想去|先去|直接去|去|帮我打开|打开|进入|切换到|切到|切去|跳到|跳去|回到|open|go\s+to|switch\s+to)\s*/i, '').trim();
      for (const rawName of matchedNames) {
        if (!rawName || rawName.trim().length < 2) continue;
        const parts = rawName.trim().split(/[\s_-]+/).filter(Boolean).map(escapeRegexClient);
        if (parts.length > 0) {
          const flexRe = new RegExp(parts.join('[\\s_-]*'), 'ig');
          rest = rest.replace(flexRe, ' ');
        }
      }
      rest = rest.replace(/[，,。.\s]*(改一下|修改一下|看看|看一下|聊聊|聊一聊|讨论一下|做点事|干活|处理一下|看看吧|吧|啊|呀|吗|呢|[？?！!])*$/gi, '').trim();
      return rest.length === 0;
    }

    function previewSmartRoute(text, projects) {
      const cleanText = String(text ?? '').trim();
      if (!cleanText) return { kind: 'assistant', isPureNav: true, matchReason: 'assistant' };
      const workspaces = Array.isArray(projects) ? projects : [];
      const normInput = normSlugClient(cleanText);
      const directHits = workspaces.filter((w) => workspaceCandidateNamesClient(w).some((name) => {
        const ns = normSlugClient(name);
        return ns.length >= 2 && normInput.includes(ns);
      }));
      if (directHits.length === 1) {
        const hit = directHits[0];
        return {
          kind: 'workspace',
          workspace: hit,
          isPureNav: detectPureNavigationIntentClient(cleanText, workspaceCandidateNamesClient(hit)),
          matchReason: 'name',
        };
      }
      if (directHits.length > 1) {
        return {
          kind: 'candidates',
          candidates: [
            ...directHits.slice(0, 4).map((w) => ({
              workspaceId: w.id,
              workspaceName: w.title || baseNameOfPathClient(w.path),
              routingProfile: w.routingProfile ?? '',
              isAssistant: false,
              isSandbox: false,
            })),
            {
              workspaceId: 'assistant',
              workspaceName: '个人助理',
              routingProfile: '日常对话、跨项目整理与临时实验',
              isAssistant: true,
              isSandbox: false,
            },
          ],
        };
      }
      return { kind: 'none', isPureNav: false, matchReason: null };
    }

    // ---- HTTP JSON API & 宿主导航 ----
    async function api(path, init = {}) {
      let response;
      try {
        response = await fetch(API_BASE + path, {
          method: init.method ?? 'GET',
          credentials: 'same-origin',
          headers: init.body !== undefined ? { 'content-type': 'application/json' } : undefined,
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
          signal: init.signal,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || init.signal?.aborted) {
          throw codeError('ABORTED', 'request aborted');
        }
        throw codeError('DISCONNECTED', 'network request failed');
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        throw codeError('BAD_RESPONSE', `HTTP ${response.status} returned no JSON`);
      }
      if (!response.ok || payload.ok === false) {
        throw codeError(payload.code ?? `HTTP_${response.status}`, payload.message ?? `HTTP ${response.status}`);
      }
      return payload.data;
    }

    function codeError(code, message) {
      const error = new Error(message);
      error.code = code;
      return error;
    }

    function normalizePath(p) {
      return typeof p === 'string' ? p.replace(/[/\\]+$/, '') : '';
    }

    function formatTime(iso, t) {
      if (!iso) return null;
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return String(iso);
      const diff = Date.now() - ms;
      if (diff >= 0 && diff < 60_000) return t ? t('timeJustNow') : 'just now';
      if (diff >= 60_000 && diff < 3600_000) {
        const mins = Math.floor(diff / 60_000);
        return t ? t('timeMinutesAgo').replace('{n}', String(mins)) : `${mins}m ago`;
      }
      if (diff >= 3600_000 && diff < 86_400_000) {
        const hrs = Math.floor(diff / 3600_000);
        return t ? t('timeHoursAgo').replace('{n}', String(hrs)) : `${hrs}h ago`;
      }
      try {
        return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      } catch {
        return new Date(ms).toLocaleString();
      }
    }

    function navigateToSession(sessionId, _meta = {}, showMessage = null) {
      if (!sessionId) return;
      const ctx = hostRef.ctx;
      try {
        ctx?.layout?.selectPanel?.(null);
      } catch { /* ignore */ }
      const ui = ctx?.uiWorkspace;
      if (ui && typeof ui.openSession === 'function') {
        ui.openSession(sessionId);
      } else {
        showMessage?.(localeRef.t('openSessionUnavailable'), 'error');
      }
    }

    function blankModelHintFromResult(res) {
      if (!res || (!res.model && !res.profileId)) return null;
      const force = res.modelSource === 'explicit-model'
        || res.modelSource === 'explicit-profile'
        || res.modelSource === 'router-profile';
      return {
        ...(res.model ? { model: res.model } : {}),
        ...(res.profileId ? { profileId: res.profileId } : {}),
        force,
      };
    }

    function navigateToWorkspaceBlank(workspaceId, draftPrompt = '', showMessage = null, modelHint = null) {
      if (!workspaceId) return;
      const ctx = hostRef.ctx;
      try {
        ctx?.layout?.selectPanel?.(null);
      } catch { /* ignore */ }
      const ui = ctx?.uiWorkspace;
      if (ui && typeof ui.startSession === 'function') {
        ui.startSession(workspaceId, draftPrompt ? { prompt: draftPrompt, whenDraftExists: 'replace' } : undefined);
        if (typeof ui.connectWorkspace === 'function') {
          Promise.resolve(ui.connectWorkspace(workspaceId)).then((sessionId) => {
            if (!sessionId) return;
            const body = {
              sessionId,
              workspaceId,
              ...(modelHint?.model ? { model: modelHint.model } : {}),
              ...(modelHint?.profileId ? { profileId: modelHint.profileId } : {}),
              ...(modelHint?.force ? { force: true } : {}),
            };
            return api('sessions/preset-model', { method: 'POST', body });
          }).catch(() => { /* 静默降级，不阻断原生跳转 */ });
        }
      } else {
        showMessage?.(localeRef.t('openSessionUnavailable'), 'error');
      }
    }

    function openFleetHome() {
      try {
        hostRef.ctx?.layout?.selectPanel?.(PANEL_ID);
      } catch { /* ignore */ }
    }

    function Chip({ tone = 'neutral', testid, children }) {
      const cls = tone === 'active'
        ? 'fleet-chip fleet-chip-active'
        : tone === 'info'
          ? 'fleet-chip fleet-chip-info'
          : tone === 'warn'
            ? 'fleet-chip fleet-chip-warn'
            : tone === 'error'
              ? 'fleet-chip fleet-chip-error'
              : 'fleet-chip';
      return h('span', { className: cls, 'data-testid': testid }, children);
    }

    function Button({ primary, danger, ghost, small, pending, disabled, onClick, children, testid, title }) {
      const classes = ['fleet-btn'];
      if (primary) classes.push('fleet-btn-primary');
      else if (danger) classes.push('fleet-btn-danger');
      else if (ghost) classes.push('fleet-btn-ghost');
      if (small) classes.push('fleet-btn-sm');
      return h('button', {
        type: 'button',
        className: classes.join(' '),
        'data-testid': testid,
        title,
        disabled: disabled || pending,
        onClick: pending ? undefined : onClick,
      }, children);
    }

    function Banner({ tone = 'error', children, testid }) {
      const cls = tone === 'warn'
        ? 'fleet-banner fleet-banner-warn'
        : tone === 'ok'
          ? 'fleet-banner fleet-banner-ok'
          : 'fleet-banner';
      return h('div', { className: cls, 'data-testid': testid }, children);
    }

    function Switch({ checked, disabled, onChange, testid }) {
      return h('label', { className: 'fleet-switch' }, [
        h('input', {
          key: 'in',
          type: 'checkbox',
          checked: Boolean(checked),
          disabled,
          'data-testid': testid,
          onChange: (e) => onChange(e.target.checked),
        }),
        h('span', { key: 'tr', className: 'fleet-switch-track' }, [
          h('span', { key: 'th', className: 'fleet-switch-thumb' }),
        ]),
      ]);
    }

    const openModalStack = [];

    function ModalDialog({ title, small, pending, onClose, footer, testid, children }) {
      React.useEffect(() => {
        const token = Symbol('fleet-modal');
        openModalStack.push(token);
        const onKey = (e) => {
          if (e.key === 'Escape' && !pending && openModalStack[openModalStack.length - 1] === token) {
            e.stopPropagation();
            onClose?.();
          }
        };
        if (typeof window !== 'undefined') {
          window.addEventListener('keydown', onKey);
        }
        return () => {
          const idx = openModalStack.lastIndexOf(token);
          if (idx >= 0) openModalStack.splice(idx, 1);
          if (typeof window !== 'undefined') {
            window.removeEventListener('keydown', onKey);
          }
        };
      }, [pending, onClose]);

      return h('div', {
        className: 'fleet-overlay',
        onClick: (e) => {
          if (e.target === e.currentTarget && !pending) {
            e.stopPropagation();
            onClose?.();
          }
        },
      }, [
        h('div', {
          key: 'dlg',
          className: `fleet-dialog${small ? ' fleet-dialog-sm' : ''}`,
          'data-testid': testid,
        }, [
          h('div', { key: 'hd', className: 'fleet-dialog-head' }, [
            h('h2', { key: 't', className: 'fleet-dialog-title' }, title),
            onClose ? h(Button, { key: 'x', ghost: true, small: true, disabled: pending, onClick: onClose }, '✕') : null,
          ]),
          h('div', { key: 'bd', className: 'fleet-dialog-body' }, children),
          footer ? h('div', { key: 'ft', className: 'fleet-dialog-foot' }, footer) : null,
        ]),
      ]);
    }

    // ---- 首次使用引导 ----
    function Onboarding({ t, onInitialized }) {
      const [rootInput, setRootInput] = React.useState('');
      const [pending, setPending] = React.useState(false);
      const [error, setError] = React.useState(null);

      async function init() {
        setPending(true);
        setError(null);
        try {
          const root = rootInput.trim();
          await api('init', { method: 'POST', body: root ? { root } : {} });
          onInitialized();
        } catch (e) {
          setError(e);
        } finally {
          setPending(false);
        }
      }

      return h('div', null, [
        h('h2', { key: 'h', className: 'fleet-h2', style: { fontSize: 18, marginTop: 4 } }, t('onboardTitle')),
        h('p', { key: 'i', className: 'fleet-sub', style: { marginBottom: 14 } }, t('onboardIntro')),
        error ? h(Banner, { key: 'e' }, `${error.code}: ${error.message}`) : null,
        h('div', { key: 'c', className: 'fleet-card' }, [
          h('div', { key: 'r', className: 'fleet-kv-item', style: { marginBottom: 12 } }, [
            h('div', { key: 'k', className: 'fleet-kv-label' }, t('controlRoot')),
            h('div', { key: 'v', className: 'fleet-kv-val', 'data-testid': 'fleet-onboard-root' }, t('defaultRoot')),
          ]),
          h('label', { key: 'rl', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('rootLabel')),
          h('input', {
            key: 'rin', className: 'fleet-input', value: rootInput, 'data-testid': 'fleet-onboard-root-input',
            placeholder: t('rootPlaceholder'), style: { marginBottom: 14 },
            onChange: (e) => setRootInput(e.target.value),
          }),
          h(Button, { key: 'b', primary: true, pending, onClick: init, testid: 'fleet-onboard-init' }, t('initButton')),
        ]),
      ]);
    }

    function BootstrapConfirmCard({ t, home, showMessage, onConfirmed }) {
      const [globalRoot, setGlobalRoot] = React.useState(home?.globalMemoryRoot ?? '');
      const [pending, setPending] = React.useState(false);

      React.useEffect(() => {
        if (home?.globalMemoryRoot) setGlobalRoot(home.globalMemoryRoot);
      }, [home?.globalMemoryRoot]);

      const submit = async () => {
        setPending(true);
        try {
          await api('bootstrap/confirm', {
            method: 'POST',
            body: {
              globalMemoryRoot: globalRoot.trim(),
              userConfirmed: true,
            },
          });
          showMessage(t('initConfirmDone'), 'ok');
          onConfirmed?.();
        } catch (e) {
          showMessage(`${e.code ?? 'INIT_FAILED'}: ${e.message}`, 'error');
        } finally {
          setPending(false);
        }
      };

      return h('div', { className: 'fleet-card fleet-card-brand', 'data-testid': 'fleet-init-confirm-card' }, [
        h('div', { key: 't', style: { fontWeight: 600, fontSize: 14.5, marginBottom: 4 } }, t('initConfirmTitle')),
        h('p', { key: 'd', className: 'fleet-sub', style: { marginBottom: 10 } }, t('initConfirmDesc')),
        h('div', { key: 'c1', className: 'fleet-kv-item', style: { marginBottom: 10 } }, [
          h('div', { key: 'k', className: 'fleet-kv-label' }, t('initControlRootLabel')),
          h('div', { key: 'v', className: 'fleet-kv-val fleet-mono' }, home?.controlRoot ?? '—'),
        ]),
        h('div', { key: 'c2', style: { marginBottom: 12 } }, [
          h('label', { key: 'k', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('initGlobalMemoryLabel')),
          h('input', {
            key: 'in', className: 'fleet-input fleet-mono', value: globalRoot,
            onChange: (e) => setGlobalRoot(e.target.value),
            'data-testid': 'fleet-init-global-root',
          }),
        ]),
        h(Button, { key: 'btn', primary: true, pending, onClick: submit, testid: 'fleet-init-confirm-btn' }, t('initConfirmBtn')),
      ]);
    }

    // ---- 开启工作区 .memory/ 记忆轻量引导弹窗 ----
    function MemoryInitModal({ t, target, onClose, onCompleted, showMessage }) {
      const [preview, setPreview] = React.useState(null);
      const [scanError, setScanError] = React.useState(null);
      const [scanning, setScanning] = React.useState(true);
      const [agentsMode, setAgentsMode] = React.useState('pointer');
      const [scanProject, setScanProject] = React.useState(false);
      const [submitting, setSubmitting] = React.useState(false);

      React.useEffect(() => {
        let cancelled = false;
        async function loadPreview() {
          setScanning(true);
          setScanError(null);
          try {
            const res = await api('workspaces/memory-preview', { method: 'POST', body: { workspaceId: target.id } });
            if (!cancelled) setPreview(res);
          } catch (e) {
            if (!cancelled) setScanError(e.message ?? 'scan failed');
          } finally {
            if (!cancelled) setScanning(false);
          }
        }
        loadPreview();
        return () => { cancelled = true; };
      }, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps

      const needsAgentsBackup = Boolean(
        preview?.scan?.hasAgentsMd && !preview?.scan?.hasMemoryMapInAgents && agentsMode === 'pointer',
      );

      async function confirmInit() {
        setSubmitting(true);
        try {
          const res = await api('workspaces/memory-init', {
            method: 'POST',
            body: { workspaceId: target.id, agentsMode, scanProject, userConfirmed: true },
          });
          if (scanProject && res?.scanDispatch?.dispatched) {
            showMessage(t('memInitDoneWithScan'), 'ok');
          } else if (scanProject && res?.scanDispatch && !res.scanDispatch.dispatched) {
            showMessage(`${t('memInitDone')} (${res.scanDispatch.message ?? res.scanDispatch.reason})`, 'warn');
          } else {
            showMessage(t('memInitDone'), 'ok');
          }
          onCompleted?.();
        } catch (e) {
          showMessage(`${e.code ?? 'FAILED'}: ${e.message}`, 'error');
        } finally {
          setSubmitting(false);
        }
      }

      const optionRowStyle = {
        display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 10px',
        borderRadius: 8, border: `1px solid ${T.border1}`, background: T.bgBase, cursor: 'pointer',
      };

      return h(ModalDialog, {
        title: `${t('memInitTitle')} · ${target.title || target.id}`,
        pending: submitting,
        onClose,
        testid: 'fleet-memory-init-modal',
        footer: [
          h(Button, { key: 'cx', disabled: submitting, onClick: onClose, testid: 'fleet-memory-init-cancel' }, t('adoptCancelBtn')),
          h(Button, {
            key: 'ok', primary: true, pending: submitting,
            disabled: scanning || Boolean(scanError),
            onClick: confirmInit, testid: 'fleet-memory-init-confirm',
          }, submitting ? t('memInitRunning') : t('memInitConfirmBtn')),
        ],
      }, [
        h('p', { key: 'desc', className: 'fleet-sub', style: { marginBottom: 10 } }, t('memInitDesc')),
        h('div', { key: 'ws', className: 'fleet-card', style: { padding: '10px 12px', marginBottom: 10 } }, [
          h('strong', { key: 'n', style: { fontSize: 13.5 } }, target.title || target.id),
          h('div', { key: 'p', className: 'fleet-ws-path', title: target.path }, target.path),
          preview?.existingDocs?.length > 0 ? h('div', { key: 'ex', className: 'fleet-muted', style: { marginTop: 4 } },
            t('memInitExistingDocs').replace('{count}', String(preview.existingDocs.length))) : null,
        ]),
        scanning ? h('p', { key: 'sc', className: 'fleet-sub' }, t('adoptScanning').replace('{count}', '1')) : null,
        scanError ? h(Banner, { key: 'err' }, `${t('adoptScanFailed')}: ${scanError}`) : null,
        !scanning && !scanError && needsAgentsBackup ? h(Banner, { key: 'warn', tone: 'warn' }, t('memInitAgentsBackupNote')) : null,
        !scanning && !scanError ? h('div', { key: 'opts', style: { display: 'grid', gap: 12 } }, [
          h('div', { key: 'g1' }, [
            h('div', { key: 'l', style: { fontSize: 12.5, fontWeight: 600, marginBottom: 6, color: T.label2 } }, t('memInitAgentsSection')),
            h('div', { key: 'r', style: { display: 'grid', gap: 6 } }, [
              h('label', { key: 'pt', style: optionRowStyle }, [
                h('input', { type: 'radio', name: 'fleet-mem-agents', checked: agentsMode === 'pointer', onChange: () => setAgentsMode('pointer'), style: { marginTop: 3 } }),
                h('span', { style: { fontSize: 12.5, lineHeight: 1.45 } }, t('memInitAgentsPointer')),
              ]),
              h('label', { key: 'nn', style: optionRowStyle }, [
                h('input', { type: 'radio', name: 'fleet-mem-agents', checked: agentsMode === 'none', onChange: () => setAgentsMode('none'), style: { marginTop: 3 } }),
                h('span', { style: { fontSize: 12.5, lineHeight: 1.45 } }, t('memInitAgentsNone')),
              ]),
            ]),
          ]),
          h('div', { key: 'g2' }, [
            h('div', { key: 'l', style: { fontSize: 12.5, fontWeight: 600, marginBottom: 6, color: T.label2 } }, t('memInitContentSection')),
            h('div', { key: 'r', style: { display: 'grid', gap: 6 } }, [
              h('label', { key: 'em', style: optionRowStyle }, [
                h('input', { type: 'radio', name: 'fleet-mem-scan', checked: !scanProject, onChange: () => setScanProject(false), style: { marginTop: 3 } }),
                h('span', { style: { fontSize: 12.5, lineHeight: 1.45 } }, t('memInitContentEmpty')),
              ]),
              h('label', { key: 'scn', style: optionRowStyle }, [
                h('input', { type: 'radio', name: 'fleet-mem-scan', checked: scanProject, onChange: () => setScanProject(true), style: { marginTop: 3 } }),
                h('span', { style: { fontSize: 12.5, lineHeight: 1.45 } }, t('memInitContentScan')),
              ]),
            ]),
          ]),
          h('p', { key: 'tip', className: 'fleet-muted', style: { margin: 0, lineHeight: 1.45 } }, t('memInitSkillTip')),
        ]) : null,
      ]);
    }

    // ---- 公共模型选择器（可搜索 + 供应商分组 + 独立思考强度药丸）& 档案预填模板库 ----
    const PROFILE_ICON_CHOICES = ['⚡', '🛠️', '🧠', '📝', '🎨', '🔍', '🚀', '📊', '📚', '🌐', '💡', '👁️', '🔒', '🪙', '🤖', '🎯'];

    const PROFILE_PRESET_GROUPS = [
      {
        groupKey: 'profileTplGroupCore',
        items: [
          { id: 'quick', icon: '⚡', nameKey: 'profileTplQuickName', descKey: 'profileTplQuickDesc' },
          { id: 'standard', icon: '🛠️', nameKey: 'profileTplStandardName', descKey: 'profileTplStandardDesc' },
          { id: 'deep', icon: '🧠', nameKey: 'profileTplDeepName', descKey: 'profileTplDeepDesc' },
          { id: 'writing', icon: '📝', nameKey: 'profileTplWritingName', descKey: 'profileTplWritingDesc' },
        ],
      },
      {
        groupKey: 'profileTplGroupEng',
        items: [
          { id: 'frontend', icon: '🎨', nameKey: 'profileTplFrontendName', descKey: 'profileTplFrontendDesc' },
          { id: 'review', icon: '🔍', nameKey: 'profileTplReviewName', descKey: 'profileTplReviewDesc' },
          { id: 'devops', icon: '🚀', nameKey: 'profileTplDevopsName', descKey: 'profileTplDevopsDesc' },
          { id: 'sql-data', icon: '📊', nameKey: 'profileTplDataName', descKey: 'profileTplDataDesc' },
        ],
      },
      {
        groupKey: 'profileTplGroupContent',
        items: [
          { id: 'long-context', icon: '📚', nameKey: 'profileTplLongCtxName', descKey: 'profileTplLongCtxDesc' },
          { id: 'translation', icon: '🌐', nameKey: 'profileTplTranslateName', descKey: 'profileTplTranslateDesc' },
          { id: 'brainstorm', icon: '💡', nameKey: 'profileTplBrainstormName', descKey: 'profileTplBrainstormDesc' },
        ],
      },
      {
        groupKey: 'profileTplGroupSpec',
        items: [
          { id: 'vision', icon: '👁️', nameKey: 'profileTplVisionName', descKey: 'profileTplVisionDesc' },
          { id: 'privacy', icon: '🔒', nameKey: 'profileTplPrivacyName', descKey: 'profileTplPrivacyDesc' },
          { id: 'economy', icon: '🪙', nameKey: 'profileTplEconomyName', descKey: 'profileTplEconomyDesc' },
        ],
      },
    ];

    function findCatalogModel(catalog, provider, model) {
      if (!provider || !model) return null;
      const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
      for (const g of groups) {
        if (g.provider !== provider) continue;
        const found = (g.models ?? []).find((m) => m.model === model);
        if (found) return { group: g, modelInfo: found };
      }
      return null;
    }

    function formatModelDisplay(slot, catalog) {
      if (!slot || !slot.provider || !slot.model) return null;
      const found = findCatalogModel(catalog, slot.provider, slot.model);
      const displayName = found?.modelInfo?.name || slot.model;
      return {
        provider: slot.provider,
        providerName: found?.group?.name || slot.provider,
        model: slot.model,
        displayName,
        effort: slot.reasoningEffort || null,
      };
    }

    function ModelPickerModal({
      t,
      title,
      catalog,
      value,
      allowClear = true,
      clearLabel,
      onSelect,
      onClose,
    }) {
      const [query, setQuery] = React.useState('');
      const [draft, setDraft] = React.useState(() => (
        value && value.provider && value.model
          ? {
            provider: value.provider,
            model: value.model,
            ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}),
          }
          : null
      ));

      const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
      const q = query.trim().toLowerCase();
      const filteredGroups = React.useMemo(() => {
        const out = [];
        for (const g of groups) {
          const models = (g.models ?? []).filter((m) => {
            if (!q) return true;
            const hay = `${g.provider} ${g.name || ''} ${m.model} ${m.name || ''}`.toLowerCase();
            return hay.includes(q);
          });
          if (models.length > 0) out.push({ ...g, models });
        }
        return out;
      }, [groups, q]);

      const selectedMeta = draft ? findCatalogModel(catalog, draft.provider, draft.model) : null;
      const selectedEfforts = Array.isArray(selectedMeta?.modelInfo?.efforts)
        ? selectedMeta.modelInfo.efforts
        : [];

      return h(ModalDialog, {
        title: title || t('modelPickerTitle'),
        small: true,
        onClose,
        testid: 'fleet-model-picker-modal',
        footer: [
          allowClear ? h(Button, {
            key: 'clr',
            ghost: true,
            testid: 'fleet-model-picker-clear',
            onClick: () => onSelect?.(null),
          }, clearLabel || t('modelPickerClearBtn')) : null,
          h(Button, { key: 'cx', onClick: onClose }, t('cancel')),
          h(Button, {
            key: 'ok',
            primary: true,
            disabled: !draft,
            testid: 'fleet-model-picker-confirm',
            onClick: () => { if (draft) onSelect?.(draft); },
          }, t('confirm')),
        ],
      }, [
        h('input', {
          key: 'q',
          className: 'fleet-input',
          'data-testid': 'fleet-model-picker-search',
          style: { marginBottom: 10 },
          placeholder: t('modelPickerSearchPlaceholder'),
          value: query,
          autoFocus: true,
          onChange: (e) => setQuery(e.target.value),
        }),

        draft ? h('div', {
          key: 'cur',
          style: {
            marginBottom: 10,
            padding: '9px 11px',
            borderRadius: 9,
            background: T.bgPlatform,
            border: `1px solid ${T.borderSelected}`,
          },
        }, [
          h('div', { key: 'row', className: 'fleet-between', style: { gap: 6 } }, [
            h('div', { key: 'l', className: 'fleet-row', style: { gap: 6 } }, [
              h('span', { key: 'p', className: 'fleet-mp-provider-tag' }, draft.provider),
              h('span', { key: 'm', style: { fontWeight: 600, fontSize: 13 } }, selectedMeta?.modelInfo?.name || draft.model),
            ]),
            draft.reasoningEffort ? h('span', { key: 'ef', className: 'fleet-mp-effort-pill' }, draft.reasoningEffort) : null,
          ]),
          selectedEfforts.length > 0 ? h('div', { key: 'eff', style: { marginTop: 8 } }, [
            h('div', { key: 'el', className: 'fleet-muted', style: { fontSize: 11.5, marginBottom: 5 } }, t('modelPickerEffortLabel')),
            h('div', { key: 'eb', className: 'fleet-effort-bar' }, [
              h('button', {
                key: '__def',
                type: 'button',
                className: 'fleet-effort-chip',
                'data-active': !draft.reasoningEffort ? 'true' : 'false',
                onClick: () => setDraft((prev) => (prev ? { provider: prev.provider, model: prev.model } : null)),
              }, t('modelPickerEffortDefault')),
              ...selectedEfforts.map((eff) => h('button', {
                key: eff,
                type: 'button',
                className: 'fleet-effort-chip',
                'data-active': draft.reasoningEffort === eff ? 'true' : 'false',
                onClick: () => setDraft((prev) => (prev ? { provider: prev.provider, model: prev.model, reasoningEffort: eff } : null)),
              }, eff)),
            ]),
          ]) : null,
        ]) : null,

        filteredGroups.length === 0
          ? h('div', { key: 'empty', className: 'fleet-empty' }, groups.length === 0 ? t('modelPickerNoCatalog') : t('modelPickerNoMatch'))
          : h('div', { key: 'list', className: 'fleet-mp-list' }, filteredGroups.map((g) => h('div', { key: g.provider }, [
            h('div', { key: 'hd', className: 'fleet-mp-group-hd' }, [
              h('span', { key: 'n' }, g.name && g.name !== g.provider ? `${g.name} (${g.provider})` : g.provider),
              h('span', { key: 'c' }, String(g.models.length)),
            ]),
            ...g.models.map((m) => {
              const isSelected = Boolean(draft && draft.provider === g.provider && draft.model === m.model);
              const efforts = Array.isArray(m.efforts) ? m.efforts : [];
              return h('div', {
                key: m.model,
                className: 'fleet-mp-item',
                'data-selected': isSelected ? 'true' : 'false',
                onClick: () => {
                  const keepEffort = isSelected && draft?.reasoningEffort && efforts.includes(draft.reasoningEffort)
                    ? draft.reasoningEffort
                    : undefined;
                  setDraft({
                    provider: g.provider,
                    model: m.model,
                    ...(keepEffort ? { reasoningEffort: keepEffort } : {}),
                  });
                },
              }, [
                h('div', { key: 'top', className: 'fleet-between', style: { gap: 8 } }, [
                  h('div', { key: 'nm', style: { minWidth: 0 } }, [
                    h('div', { key: 't', style: { fontSize: 13, fontWeight: isSelected ? 600 : 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.name || m.model),
                    m.name && m.name !== m.model ? h('div', { key: 'id', className: 'fleet-mono fleet-muted', style: { fontSize: 11 } }, m.model) : null,
                  ]),
                  h('div', { key: 'rt', className: 'fleet-row', style: { gap: 5, flexShrink: 0 } }, [
                    efforts.length > 0 ? h('span', { key: 'ec', className: 'fleet-chip' }, `${efforts.length} ${t('modelPickerEffortsUnit')}`) : null,
                    isSelected ? h('span', { key: 'ck', style: { color: T.brand, fontWeight: 700, fontSize: 13 } }, '✓') : null,
                  ]),
                ]),
              ]);
            }),
          ]))),
      ]);
    }

    function ModelPickerTrigger({
      t,
      catalog,
      value,
      placeholder,
      disabled,
      testid,
      pickerTitle,
      allowClear = true,
      clearLabel,
      onChange,
    }) {
      const [open, setOpen] = React.useState(false);
      const info = formatModelDisplay(value, catalog);
      return h(React.Fragment, null, [
        h('button', {
          key: 'btn',
          type: 'button',
          className: 'fleet-model-picker-btn',
          'data-testid': testid,
          disabled,
          onClick: () => setOpen(true),
        }, [
          info
            ? h('div', { key: 'val', className: 'fleet-row', style: { gap: 6, flex: 1, minWidth: 0, maxWidth: '100%', flexWrap: 'nowrap', overflow: 'hidden' } }, [
              h('span', { key: 'p', className: 'fleet-mp-provider-tag' }, info.provider),
              h('span', { key: 'm', style: { fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, info.displayName),
              info.effort ? h('span', { key: 'e', className: 'fleet-mp-effort-pill' }, info.effort) : null,
            ])
            : h('span', { key: 'ph', className: 'fleet-muted', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, placeholder || t('modelPickerPlaceholder')),
          h('span', { key: 'ar', className: 'fleet-muted', style: { flexShrink: 0, fontSize: 11 } }, '▾'),
        ]),
        open ? h(ModelPickerModal, {
          key: 'modal',
          t,
          title: pickerTitle,
          catalog,
          value,
          allowClear,
          clearLabel,
          onClose: () => setOpen(false),
          onSelect: (nextSlot) => {
            setOpen(false);
            onChange?.(nextSlot);
          },
        }) : null,
      ]);
    }

    // ---- 统一模型选择器（策略 / 模型档案 / 全部具体模型三段同框，消灭胶囊+下拉框割裂感）----
    function UnifiedModelPickerModal({
      t,
      title,
      catalog,
      profiles = [],
      strategies = [],
      profileAsSlot = false,
      value,
      onSelect,
      onClose,
    }) {
      const [query, setQuery] = React.useState('');
      const [draftSlot, setDraftSlot] = React.useState(() => (
        value?.kind === 'model' && value.slot?.provider && value.slot?.model
          ? {
            provider: value.slot.provider,
            model: value.slot.model,
            ...(value.slot.reasoningEffort ? { reasoningEffort: value.slot.reasoningEffort } : {}),
          }
          : null
      ));

      const q = query.trim().toLowerCase();
      const filteredStrategies = React.useMemo(() => {
        const list = Array.isArray(strategies) ? strategies : [];
        if (!q) return list;
        return list.filter((s) => `${s.label || ''} ${s.desc || ''} ${s.key || ''}`.toLowerCase().includes(q));
      }, [strategies, q]);

      const filteredProfiles = React.useMemo(() => {
        const list = Array.isArray(profiles) ? profiles : [];
        if (!q) return list;
        return list.filter((p) => {
          const hay = `${p.name || ''} ${p.id || ''} ${p.description || ''} ${p.provider || ''} ${p.model || ''}`.toLowerCase();
          return hay.includes(q);
        });
      }, [profiles, q]);

      const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
      const filteredGroups = React.useMemo(() => {
        const out = [];
        for (const g of groups) {
          const models = (g.models ?? []).filter((m) => {
            if (!q) return true;
            const hay = `${g.provider} ${g.name || ''} ${m.model} ${m.name || ''}`.toLowerCase();
            return hay.includes(q);
          });
          if (models.length > 0) out.push({ ...g, models });
        }
        return out;
      }, [groups, q]);

      const selectedMeta = draftSlot ? findCatalogModel(catalog, draftSlot.provider, draftSlot.model) : null;
      const selectedEfforts = Array.isArray(selectedMeta?.modelInfo?.efforts)
        ? selectedMeta.modelInfo.efforts
        : [];
      const hasAnySection = filteredStrategies.length > 0 || filteredProfiles.length > 0 || filteredGroups.length > 0;

      return h(ModalDialog, {
        title: title || t('modelPickerTitle'),
        small: true,
        onClose,
        testid: 'fleet-unified-model-picker-modal',
        footer: [
          h(Button, { key: 'cx', onClick: onClose }, t('cancel')),
          draftSlot ? h(Button, {
            key: 'ok',
            primary: true,
            testid: 'fleet-model-picker-confirm',
            onClick: () => onSelect?.({ kind: 'model', slot: draftSlot }),
          }, t('confirm')) : null,
        ],
      }, [
        h('input', {
          key: 'q',
          className: 'fleet-input',
          'data-testid': 'fleet-model-picker-search',
          style: { marginBottom: 10 },
          placeholder: t('unifiedPickerSearchPlaceholder'),
          value: query,
          autoFocus: true,
          onChange: (e) => setQuery(e.target.value),
        }),

        // 选中具体模型时在顶部显示当前草稿与思考深度切换栏
        draftSlot ? h('div', {
          key: 'cur',
          style: {
            marginBottom: 10,
            padding: '9px 11px',
            borderRadius: 9,
            background: T.bgPlatform,
            border: `1px solid ${T.borderSelected}`,
          },
        }, [
          h('div', { key: 'row', className: 'fleet-between', style: { gap: 6 } }, [
            h('div', { key: 'l', className: 'fleet-row', style: { gap: 6 } }, [
              h('span', { key: 'p', className: 'fleet-mp-provider-tag' }, draftSlot.provider),
              h('span', { key: 'm', style: { fontWeight: 600, fontSize: 13 } }, selectedMeta?.modelInfo?.name || draftSlot.model),
            ]),
            draftSlot.reasoningEffort ? h('span', { key: 'ef', className: 'fleet-mp-effort-pill' }, draftSlot.reasoningEffort) : null,
          ]),
          selectedEfforts.length > 0 ? h('div', { key: 'eff', style: { marginTop: 8 } }, [
            h('div', { key: 'el', className: 'fleet-muted', style: { fontSize: 11.5, marginBottom: 5 } }, t('modelPickerEffortLabel')),
            h('div', { key: 'eb', className: 'fleet-effort-bar' }, [
              h('button', {
                key: '__def',
                type: 'button',
                className: 'fleet-effort-chip',
                'data-active': !draftSlot.reasoningEffort ? 'true' : 'false',
                onClick: () => setDraftSlot((prev) => (prev ? { provider: prev.provider, model: prev.model } : null)),
              }, t('modelPickerEffortDefault')),
              ...selectedEfforts.map((eff) => h('button', {
                key: eff,
                type: 'button',
                className: 'fleet-effort-chip',
                'data-active': draftSlot.reasoningEffort === eff ? 'true' : 'false',
                onClick: () => setDraftSlot((prev) => (prev ? { provider: prev.provider, model: prev.model, reasoningEffort: eff } : null)),
              }, eff)),
            ]),
          ]) : null,
        ]) : null,

        !hasAnySection
          ? h('div', { key: 'empty', className: 'fleet-empty' }, groups.length === 0 && profiles.length === 0 ? t('modelPickerNoCatalog') : t('modelPickerNoMatch'))
          : h('div', { key: 'list', className: 'fleet-mp-list' }, [
            // 一、快捷/智能策略
            filteredStrategies.length > 0 ? h('div', { key: 'sec-strat' }, [
              h('div', { key: 'hd', className: 'fleet-mp-group-hd' }, [
                h('span', { key: 'n' }, t('unifiedPickerSecStrategies')),
                h('span', { key: 'c' }, String(filteredStrategies.length)),
              ]),
              ...filteredStrategies.map((st) => {
                const isSelected = !draftSlot && value?.kind === 'strategy' && value.key === st.key;
                return h('div', {
                  key: st.key,
                  className: 'fleet-mp-item',
                  'data-selected': isSelected ? 'true' : 'false',
                  'data-testid': `fleet-unified-opt-strategy-${st.key}`,
                  onClick: () => onSelect?.({ kind: 'strategy', key: st.key }),
                }, [
                  h('div', { key: 'top', className: 'fleet-between', style: { gap: 8 } }, [
                    h('div', { key: 'nm', style: { minWidth: 0 } }, [
                      h('div', { key: 't', style: { fontSize: 13, fontWeight: isSelected ? 600 : 500 } }, `${st.icon ? `${st.icon} ` : ''}${st.label}`),
                      st.desc ? h('div', { key: 'd', className: 'fleet-muted', style: { fontSize: 11, marginTop: 1 } }, st.desc) : null,
                    ]),
                    h('div', { key: 'rt', className: 'fleet-row', style: { gap: 5, flexShrink: 0 } }, [
                      st.badge ? h('span', { key: 'bg', className: 'fleet-chip' }, st.badge) : null,
                      isSelected ? h('span', { key: 'ck', style: { color: T.brand, fontWeight: 700, fontSize: 13 } }, '✓') : null,
                    ]),
                  ]),
                ]);
              }),
            ]) : null,

            // 二、我的模型档案
            filteredProfiles.length > 0 ? h('div', { key: 'sec-prof' }, [
              h('div', { key: 'hd', className: 'fleet-mp-group-hd' }, [
                h('span', { key: 'n' }, t('unifiedPickerSecProfiles')),
                h('span', { key: 'c' }, String(filteredProfiles.length)),
              ]),
              ...filteredProfiles.map((p) => {
                const bound = Boolean(p.provider && p.model);
                const isSelected = !draftSlot && !profileAsSlot && value?.kind === 'profile' && value.profileId === p.id;
                const pInfo = bound ? formatModelDisplay({ provider: p.provider, model: p.model, reasoningEffort: p.reasoningEffort }, catalog) : null;
                return h('div', {
                  key: p.id,
                  className: 'fleet-mp-item',
                  'data-selected': isSelected ? 'true' : 'false',
                  'data-testid': `fleet-unified-opt-profile-${p.id}`,
                  style: bound ? undefined : { opacity: 0.5, cursor: 'not-allowed' },
                  onClick: () => {
                    if (!bound) return;
                    if (profileAsSlot) {
                      onSelect?.({
                        kind: 'model',
                        slot: {
                          provider: p.provider,
                          model: p.model,
                          ...(p.reasoningEffort ? { reasoningEffort: p.reasoningEffort } : {}),
                        },
                      });
                    } else {
                      onSelect?.({ kind: 'profile', profileId: p.id });
                    }
                  },
                }, [
                  h('div', { key: 'top', className: 'fleet-between', style: { gap: 8 } }, [
                    h('div', { key: 'nm', style: { minWidth: 0 } }, [
                      h('div', { key: 't', style: { fontSize: 13, fontWeight: isSelected ? 600 : 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        `${p.icon || '✨'} ${p.name}`),
                      h('div', { key: 'd', className: 'fleet-muted', style: { fontSize: 11, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                        bound
                          ? `${p.provider}/${pInfo?.displayName || p.model}${profileAsSlot ? ` · ${t('unifiedPickerProfileAsSlotHint')}` : ''}`
                          : t('profileUnboundTag')),
                    ]),
                    h('div', { key: 'rt', className: 'fleet-row', style: { gap: 5, flexShrink: 0 } }, [
                      p.reasoningEffort ? h('span', { key: 'ef', className: 'fleet-mp-effort-pill' }, p.reasoningEffort) : null,
                      isSelected ? h('span', { key: 'ck', style: { color: T.brand, fontWeight: 700, fontSize: 13 } }, '✓') : null,
                    ]),
                  ]),
                ]);
              }),
            ]) : null,

            // 三、全部具体模型（按供应商分组）
            filteredGroups.length > 0 ? h('div', { key: 'sec-models' }, [
              h('div', { key: 'sec-hd', className: 'fleet-mp-group-hd' }, [
                h('span', { key: 'n' }, t('unifiedPickerSecModels')),
                h('span', { key: 'c' }, String(filteredGroups.reduce((acc, g) => acc + g.models.length, 0))),
              ]),
              ...filteredGroups.map((g) => h('div', { key: g.provider }, [
                h('div', { key: 'hd', className: 'fleet-mp-group-hd', style: { fontSize: 11, opacity: 0.85 } }, [
                  h('span', { key: 'n' }, g.name && g.name !== g.provider ? `${g.name} (${g.provider})` : g.provider),
                  h('span', { key: 'c' }, String(g.models.length)),
                ]),
                ...g.models.map((m) => {
                  const isSelected = Boolean(draftSlot && draftSlot.provider === g.provider && draftSlot.model === m.model);
                  const efforts = Array.isArray(m.efforts) ? m.efforts : [];
                  return h('div', {
                    key: m.model,
                    className: 'fleet-mp-item',
                    'data-selected': isSelected ? 'true' : 'false',
                    onClick: () => {
                      const keepEffort = isSelected && draftSlot?.reasoningEffort && efforts.includes(draftSlot.reasoningEffort)
                        ? draftSlot.reasoningEffort
                        : undefined;
                      const nextSlot = {
                        provider: g.provider,
                        model: m.model,
                        ...(keepEffort ? { reasoningEffort: keepEffort } : {}),
                      };
                      // 若该模型无思考深度可选，双击/再点即确认；有思考深度时在顶部栏自由切换后点确认
                      if (efforts.length === 0) {
                        onSelect?.({ kind: 'model', slot: nextSlot });
                      } else {
                        setDraftSlot(nextSlot);
                      }
                    },
                  }, [
                    h('div', { key: 'top', className: 'fleet-between', style: { gap: 8 } }, [
                      h('div', { key: 'nm', style: { minWidth: 0 } }, [
                        h('div', { key: 't', style: { fontSize: 13, fontWeight: isSelected ? 600 : 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.name || m.model),
                        m.name && m.name !== m.model ? h('div', { key: 'id', className: 'fleet-mono fleet-muted', style: { fontSize: 11 } }, m.model) : null,
                      ]),
                      h('div', { key: 'rt', className: 'fleet-row', style: { gap: 5, flexShrink: 0 } }, [
                        efforts.length > 0 ? h('span', { key: 'ec', className: 'fleet-chip' }, `${efforts.length} ${t('modelPickerEffortsUnit')}`) : null,
                        isSelected ? h('span', { key: 'ck', style: { color: T.brand, fontWeight: 700, fontSize: 13 } }, '✓') : null,
                      ]),
                    ]),
                  ]);
                }),
              ])),
            ]) : null,
          ]),
      ]);
    }

    function UnifiedModelPickerTrigger({
      t,
      catalog,
      profiles = [],
      strategies = [],
      profileAsSlot = false,
      value,
      placeholder,
      disabled,
      testid,
      pickerTitle,
      onChange,
    }) {
      const [open, setOpen] = React.useState(false);

      const renderSummary = () => {
        if (value?.kind === 'profile' && value.profileId) {
          const prof = (profiles ?? []).find((p) => p.id === value.profileId);
          if (prof) {
            const pInfo = prof.provider && prof.model ? formatModelDisplay({ provider: prof.provider, model: prof.model, reasoningEffort: prof.reasoningEffort }, catalog) : null;
            return h('div', { key: 'val', className: 'fleet-row', style: { gap: 6, flex: 1, minWidth: 0, maxWidth: '100%', flexWrap: 'nowrap', overflow: 'hidden' } }, [
              h('span', { key: 'tag', className: 'fleet-mp-provider-tag' }, t('unifiedPickerTagProfile')),
              h('span', { key: 'nm', style: { fontWeight: 500, minWidth: 0, flexShrink: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${prof.icon || '✨'} ${prof.name}`),
              pInfo ? h('span', { key: 'm', className: 'fleet-muted', style: { fontSize: 11.5, minWidth: 0, flexShrink: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `· ${pInfo.displayName}`) : null,
              prof.reasoningEffort ? h('span', { key: 'e', className: 'fleet-mp-effort-pill' }, prof.reasoningEffort) : null,
            ]);
          }
        }
        if (value?.kind === 'model' && value.slot?.provider && value.slot?.model) {
          const info = formatModelDisplay(value.slot, catalog);
          if (info) {
            return h('div', { key: 'val', className: 'fleet-row', style: { gap: 6, flex: 1, minWidth: 0, maxWidth: '100%', flexWrap: 'nowrap', overflow: 'hidden' } }, [
              h('span', { key: 'p', className: 'fleet-mp-provider-tag' }, info.provider),
              h('span', { key: 'm', style: { fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, info.displayName),
              info.effort ? h('span', { key: 'e', className: 'fleet-mp-effort-pill' }, info.effort) : null,
            ]);
          }
        }
        if (value?.kind === 'strategy' && value.key) {
          const st = (strategies ?? []).find((s) => s.key === value.key);
          if (st) {
            return h('div', { key: 'val', className: 'fleet-row', style: { gap: 6, flex: 1, minWidth: 0, maxWidth: '100%', flexWrap: 'nowrap', overflow: 'hidden' } }, [
              h('span', { key: 'tag', className: 'fleet-mp-provider-tag' }, t('unifiedPickerTagStrategy')),
              h('span', { key: 'm', style: { fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${st.icon ? `${st.icon} ` : ''}${st.label}`),
            ]);
          }
        }
        return h('span', { key: 'ph', className: 'fleet-muted', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, placeholder || t('modelPickerPlaceholder'));
      };

      return h(React.Fragment, null, [
        h('button', {
          key: 'btn',
          type: 'button',
          className: 'fleet-model-picker-btn',
          'data-testid': testid,
          disabled,
          onClick: () => setOpen(true),
        }, [
          renderSummary(),
          h('span', { key: 'ar', className: 'fleet-muted', style: { flexShrink: 0, fontSize: 11 } }, '▾'),
        ]),
        open ? h(UnifiedModelPickerModal, {
          key: 'modal',
          t,
          title: pickerTitle,
          catalog,
          profiles,
          strategies,
          profileAsSlot,
          value,
          onClose: () => setOpen(false),
          onSelect: (nextVal) => {
            setOpen(false);
            onChange?.(nextVal);
          },
        }) : null,
      ]);
    }

    // ---- 模型档案新建/编辑弹窗（含 14 项分类一键预填模板）----
    function ProfileEditorModal({
      t,
      catalog,
      profile,
      existingIds,
      isDefault,
      onSave,
      onClose,
    }) {
      const isNew = !profile;
      const [selectedTplId, setSelectedTplId] = React.useState(null);
      const [icon, setIcon] = React.useState(profile?.icon || '✨');
      const [name, setName] = React.useState(profile?.name || '');
      const [whenToUse, setWhenToUse] = React.useState(profile?.whenToUse || '');
      const [slot, setSlot] = React.useState(() => (
        profile?.provider && profile?.model
          ? {
            provider: profile.provider,
            model: profile.model,
            ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort } : {}),
          }
          : null
      ));
      const [setAsDefault, setSetAsDefault] = React.useState(Boolean(isDefault));
      const [showTemplates, setShowTemplates] = React.useState(isNew);

      function applyTemplate(tpl) {
        setSelectedTplId(tpl.id);
        setIcon(tpl.icon);
        setName(t(tpl.nameKey));
        setWhenToUse(t(tpl.descKey));
      }

      function handleSubmit() {
        const cleanName = name.trim();
        if (!cleanName) return;
        let finalId = profile?.id;
        if (!finalId) {
          const base = selectedTplId || cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'custom';
          finalId = base;
          let seq = 2;
          while (existingIds?.has(finalId)) {
            finalId = `${base}-${seq}`;
            seq += 1;
          }
        }
        onSave?.({
          profile: {
            id: finalId,
            name: cleanName,
            icon: icon || '✨',
            provider: slot?.provider ?? null,
            model: slot?.model ?? null,
            ...(slot?.reasoningEffort ? { reasoningEffort: slot.reasoningEffort } : {}),
            whenToUse: whenToUse.trim(),
            enabled: profile ? profile.enabled !== false : true,
            fallbacks: Array.isArray(profile?.fallbacks) ? profile.fallbacks : [],
          },
          setAsDefault: setAsDefault && Boolean(slot?.provider && slot?.model),
        });
      }

      return h(ModalDialog, {
        title: isNew ? t('profileModalAddTitle') : t('profileModalEditTitle').replace('{name}', profile.name || profile.id),
        onClose,
        testid: 'fleet-profile-editor-modal',
        footer: [
          h(Button, { key: 'cx', onClick: onClose }, t('cancel')),
          h(Button, {
            key: 'ok',
            primary: true,
            disabled: !name.trim(),
            testid: 'fleet-profile-editor-save',
            onClick: handleSubmit,
          }, t('profileModalSaveBtn')),
        ],
      }, [
        // 分类一键预填模板画廊（新建默认展开，编辑时可折叠打开套用）
        h('div', { key: 'tpl-wrap', style: { marginBottom: 14 } }, [
          h('div', { key: 'thd', className: 'fleet-between', style: { marginBottom: showTemplates ? 8 : 0 } }, [
            h('span', { key: 'tl', style: { fontSize: 12.5, fontWeight: 600, color: T.label2 } }, t('profileTplSectionTitle')),
            h(Button, {
              key: 'tg',
              small: true,
              ghost: true,
              testid: 'fleet-profile-tpl-toggle',
              onClick: () => setShowTemplates((v) => !v),
            }, showTemplates ? t('advisorCollapseBtn') : t('profileTplExpandBtn')),
          ]),
          showTemplates ? h('div', {
            key: 'tbody',
            'data-testid': 'fleet-profile-templates',
            style: {
              maxHeight: 230,
              overflowY: 'auto',
              padding: '8px 10px',
              borderRadius: 10,
              background: T.bgPlatform,
              border: `1px solid ${T.border1}`,
            },
          }, PROFILE_PRESET_GROUPS.map((grp) => {
            // 核心组在新建时仅优先展示尚未存在的，或全部展示并标「已存在」方便恢复/建变体
            return h('div', { key: grp.groupKey, className: 'fleet-tpl-section' }, [
              h('div', { key: 'gt', className: 'fleet-tpl-section-title' }, t(grp.groupKey)),
              h('div', { key: 'gg', className: 'fleet-tpl-grid' }, grp.items.map((tpl) => {
                const exists = existingIds?.has(tpl.id);
                const active = selectedTplId === tpl.id;
                return h('button', {
                  key: tpl.id,
                  type: 'button',
                  className: 'fleet-tpl-btn',
                  'data-active': active ? 'true' : 'false',
                  'data-testid': `fleet-profile-tpl-${tpl.id}`,
                  onClick: () => applyTemplate(tpl),
                }, [
                  h('span', { key: 'i', style: { fontSize: 16, lineHeight: 1.2, flexShrink: 0 } }, tpl.icon),
                  h('div', { key: 'c', style: { minWidth: 0, flex: 1 } }, [
                    h('div', { key: 'r', className: 'fleet-between', style: { gap: 4 } }, [
                      h('span', { key: 'n', style: { fontSize: 12.5, fontWeight: 600 } }, t(tpl.nameKey)),
                      exists ? h('span', { key: 'ex', className: 'fleet-chip', style: { fontSize: 10, padding: '0 5px' } }, t('profileTplAddedBadge')) : null,
                    ]),
                    h('div', { key: 'd', className: 'fleet-muted', style: { fontSize: 11, marginTop: 2, lineHeight: 1.35, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t(tpl.descKey)),
                  ]),
                ]);
              })),
            ]);
          })) : null,
        ]),

        h('div', { key: 'f-ico', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 5 } }, t('profileIconLabel')),
          h('div', { key: 'row', className: 'fleet-icon-row' }, PROFILE_ICON_CHOICES.map((ic) => h('button', {
            key: ic,
            type: 'button',
            className: 'fleet-icon-opt',
            'data-active': icon === ic ? 'true' : 'false',
            onClick: () => setIcon(ic),
          }, ic))),
        ]),

        h('div', { key: 'f-name', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('profileNameLabel')),
          h('input', {
            key: 'in',
            className: 'fleet-input',
            'data-testid': 'fleet-profile-name-input',
            placeholder: t('profileNamePlaceholder'),
            value: name,
            maxLength: 32,
            onChange: (e) => setName(e.target.value),
          }),
        ]),

        h('div', { key: 'f-model', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('profileModelLabel')),
          h(ModelPickerTrigger, {
            key: 'mp',
            t,
            catalog,
            value: slot,
            placeholder: t('profileModelUnboundPlaceholder'),
            pickerTitle: t('profileModelPickerTitle'),
            clearLabel: t('profileModelUnbindBtn'),
            testid: 'fleet-profile-model-trigger',
            onChange: setSlot,
          }),
        ]),

        h('div', { key: 'f-desc', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('profileWhenToUseLabel')),
          h('textarea', {
            key: 'ta',
            className: 'fleet-textarea',
            'data-testid': 'fleet-profile-desc-input',
            style: { minHeight: 62 },
            placeholder: t('profileWhenToUsePlaceholder'),
            value: whenToUse,
            maxLength: 160,
            onChange: (e) => setWhenToUse(e.target.value),
          }),
          h('div', { key: 'h', className: 'fleet-muted', style: { marginTop: 4 } }, t('profileWhenToUseHint')),
        ]),

        slot?.provider && slot?.model ? h('label', {
          key: 'f-def',
          className: 'fleet-row',
          style: { gap: 8, cursor: 'pointer', fontSize: 13, padding: '6px 2px' },
        }, [
          h('input', {
            key: 'cb',
            type: 'checkbox',
            checked: setAsDefault,
            onChange: (e) => setSetAsDefault(e.target.checked),
          }),
          h('span', { key: 'tx' }, t('profileSetAsDefaultCheck')),
        ]) : null,
      ]);
    }

    // ---- 工作区路由配置弹窗（名片、常用别名、负责话题与固定模型策略）----
    function WorkspaceRoutingModal({ t, target, modelRouting, catalog, onClose, onSaved, showMessage }) {
      const [profile, setProfile] = React.useState(target?.routingProfile ?? '');
      const [aliases, setAliases] = React.useState((target?.routingAliases ?? []).join(', '));
      const [topics, setTopics] = React.useState((target?.routingTopics ?? []).join(', '));
      const initWsModel = target?.routingModel
        ?? (target?.routingTier ? { mode: 'profile', profileId: ({ fast: 'quick', standard: 'standard', deep: 'deep' })[target.routingTier] } : null);
      const [modelMode, setModelMode] = React.useState(initWsModel?.mode || 'auto');
      const [pinnedProfileId, setPinnedProfileId] = React.useState(initWsModel?.mode === 'profile' ? (initWsModel.profileId || '') : '');
      const [pinnedModel, setPinnedModel] = React.useState(initWsModel?.mode === 'model' ? (initWsModel.model || null) : null);
      const initMemPol = target?.memoryPolicy ?? { automation: 'inherit', gitSyncMode: 'inherit', excludeEpisodesOnPush: 'inherit' };
      const [memAutomation, setMemAutomation] = React.useState(initMemPol.automation || 'inherit');
      const [memGitSync, setMemGitSync] = React.useState(initMemPol.gitSyncMode || 'inherit');
      const [memExcludeEp, setMemExcludeEp] = React.useState(
        initMemPol.excludeEpisodesOnPush === true ? 'true' : (initMemPol.excludeEpisodesOnPush === false ? 'false' : 'inherit'),
      );
      const [refreshing, setRefreshing] = React.useState(false);
      const [pending, setPending] = React.useState(false);
      const [error, setError] = React.useState(null);

      const allProfiles = Array.isArray(modelRouting?.profiles) ? modelRouting.profiles : [];
      const activeProfiles = allProfiles.filter((p) => p.provider && p.model);

      async function refreshFromReadme() {
        setRefreshing(true);
        setError(null);
        try {
          const res = await api('workspaces/profile-refresh', { method: 'POST', body: { workspaceId: target.id } });
          if (res?.updated && res.description) {
            setProfile(res.description);
            showMessage(t('botProfileRefreshed'), 'ok');
          } else {
            showMessage(t('botProfileNoMatch'), 'warn');
          }
        } catch (e) {
          setError(e);
        } finally {
          setRefreshing(false);
        }
      }

      async function save() {
        setPending(true);
        setError(null);
        try {
          let workspaceModel = { mode: 'auto' };
          if (modelMode === 'profile' && pinnedProfileId) {
            workspaceModel = { mode: 'profile', profileId: pinnedProfileId };
          } else if (modelMode === 'model' && pinnedModel?.provider && pinnedModel?.model) {
            workspaceModel = { mode: 'model', model: pinnedModel };
          }
          await api('workspaces/routing', {
            method: 'POST',
            body: {
              workspaceId: target.id,
              routingProfile: profile,
              aliases,
              topics,
              workspaceModel,
              memoryPolicy: {
                automation: memAutomation,
                gitSyncMode: memGitSync,
                excludeEpisodesOnPush: memExcludeEp === 'true' ? true : (memExcludeEp === 'false' ? false : 'inherit'),
              },
            },
          });
          showMessage(t('wsRoutingSaved'), 'ok');
          onSaved?.();
        } catch (e) {
          setError(e);
          setPending(false);
        }
      }

      return h(ModalDialog, {
        title: t('wsRoutingTitle').replace('{name}', target?.title || target?.id || ''),
        small: true,
        pending,
        onClose,
        testid: 'fleet-ws-routing-modal',
        footer: [
          h(Button, { key: 'cx', disabled: pending, onClick: onClose }, t('cancel')),
          h(Button, { key: 'ok', primary: true, pending, onClick: save, testid: 'fleet-ws-routing-save' }, t('wsRoutingSave')),
        ],
      }, [
        error ? h(Banner, { key: 'err' }, `${error.code ?? 'FAILED'}: ${error.message}`) : null,
        h('div', { key: 'f1', style: { marginBottom: 12 } }, [
          h('div', { key: 'hd', className: 'fleet-between', style: { marginBottom: 4 } }, [
            h('label', { key: 'l', className: 'fleet-kv-label' }, t('wsRoutingProfileLabel')),
            h(Button, { key: 'rf', small: true, ghost: true, pending: refreshing, onClick: refreshFromReadme }, t('botProfileRefreshBtn')),
          ]),
          h('input', {
            key: 'in',
            className: 'fleet-input',
            'data-testid': 'fleet-ws-routing-profile',
            placeholder: t('wsRoutingProfilePlaceholder'),
            value: profile,
            onChange: (e) => setProfile(e.target.value),
          }),
        ]),
        h('div', { key: 'f2', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('wsRoutingAliasesLabel')),
          h('input', {
            key: 'in',
            className: 'fleet-input',
            'data-testid': 'fleet-ws-routing-aliases',
            placeholder: t('wsRoutingAliasesPlaceholder'),
            value: aliases,
            onChange: (e) => setAliases(e.target.value),
          }),
          h('div', { key: 'h', className: 'fleet-muted', style: { marginTop: 4 } }, t('wsRoutingAliasesHint')),
        ]),
        h('div', { key: 'f3', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('wsRoutingTopicsLabel')),
          h('input', {
            key: 'in',
            className: 'fleet-input',
            'data-testid': 'fleet-ws-routing-topics',
            placeholder: t('wsRoutingTopicsPlaceholder'),
            value: topics,
            onChange: (e) => setTopics(e.target.value),
          }),
          h('div', { key: 'h', className: 'fleet-muted', style: { marginTop: 4 } }, t('wsRoutingTopicsHint')),
        ]),
        h('div', { key: 'f4' }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 6 } }, t('wsRoutingModelPolicyLabel')),
          h(UnifiedModelPickerTrigger, {
            key: 'ump',
            t,
            catalog,
            profiles: allProfiles,
            strategies: [
              { key: 'auto', icon: '✨', label: t('wsRoutingModelAuto') },
            ],
            value: modelMode === 'profile' && pinnedProfileId
              ? { kind: 'profile', profileId: pinnedProfileId }
              : (modelMode === 'model' && pinnedModel?.provider && pinnedModel?.model
                ? { kind: 'model', slot: pinnedModel }
                : { kind: 'strategy', key: 'auto' }),
            pickerTitle: t('wsRoutingModelPolicyLabel'),
            placeholder: t('wsRoutingModelAuto'),
            testid: 'fleet-ws-routing-model-picker',
            onChange: (next) => {
              if (!next || next.kind === 'strategy') {
                setModelMode('auto');
                setPinnedProfileId('');
                setPinnedModel(null);
              } else if (next.kind === 'profile') {
                setModelMode('profile');
                setPinnedProfileId(next.profileId);
                setPinnedModel(null);
              } else if (next.kind === 'model') {
                setModelMode('model');
                setPinnedProfileId('');
                setPinnedModel(next.slot);
              }
            },
          }),
        ]),
        h('div', {
          key: 'f5',
          'data-testid': 'fleet-ws-routing-memory-policy',
          style: { marginTop: 14, paddingTop: 12, borderTop: `1px solid ${T.border1}`, display: 'flex', flexDirection: 'column', gap: 8 },
        }, [
          h('label', { key: 'l', className: 'fleet-kv-label' }, t('wsMemPolicyTitle')),
          h('div', { key: 'auto-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
            h('span', { key: 'k', className: 'fleet-muted', style: { fontSize: 12 } }, t('wsMemPolicyAutoLabel')),
            h('div', { key: 'seg', className: 'fleet-pill-group' }, [
              ['inherit', t('wsMemPolicyInherit')],
              ['enabled', t('wsMemPolicyEnabled')],
              ['disabled', t('wsMemPolicyDisabled')],
            ].map(([val, label]) => h('button', {
              key: val,
              type: 'button',
              className: 'fleet-pill',
              style: { fontSize: 11.5, padding: '2px 8px' },
              'data-active': memAutomation === val ? 'true' : 'false',
              onClick: () => setMemAutomation(val),
            }, label))),
          ]),
          h('div', { key: 'git-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
            h('span', { key: 'k', className: 'fleet-muted', style: { fontSize: 12 } }, t('wsMemPolicyGitLabel')),
            h('div', { key: 'seg', className: 'fleet-pill-group' }, [
              ['inherit', t('wsMemPolicyInherit')],
              ['off', t('memAutoGitModeOff')],
              ['commit', t('memAutoGitModeCommit')],
              ['sync', t('memAutoGitModeSync')],
            ].map(([val, label]) => h('button', {
              key: val,
              type: 'button',
              className: 'fleet-pill',
              style: { fontSize: 11.5, padding: '2px 8px' },
              'data-active': memGitSync === val ? 'true' : 'false',
              onClick: () => setMemGitSync(val),
            }, label))),
          ]),
          h('div', { key: 'ep-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
            h('span', { key: 'k', className: 'fleet-muted', style: { fontSize: 12 } }, t('wsMemPolicyExcludeEpLabel')),
            h('div', { key: 'seg', className: 'fleet-pill-group' }, [
              ['inherit', t('wsMemPolicyInherit')],
              ['true', t('wsMemPolicyExclude')],
              ['false', t('wsMemPolicyInclude')],
            ].map(([val, label]) => h('button', {
              key: val,
              type: 'button',
              className: 'fleet-pill',
              style: { fontSize: 11.5, padding: '2px 8px' },
              'data-active': memExcludeEp === val ? 'true' : 'false',
              onClick: () => setMemExcludeEp(val),
            }, label))),
          ]),
        ]),
      ]);
    }

    // ---- 工作区管理页签 ----
    function WorkspacesView({ t, home, onChanged, showMessage }) {
      const [discovered, setDiscovered] = React.useState(null);
      const [filterMode, setFilterMode] = React.useState('all');
      const [search, setSearch] = React.useState('');
      const [selectedIds, setSelectedIds] = React.useState(() => new Set());
      const [memoryTarget, setMemoryTarget] = React.useState(null);
      const [routingTarget, setRoutingTarget] = React.useState(null);
      const [busyId, setBusyId] = React.useState(null);
      const [batchAdopting, setBatchAdopting] = React.useState(false);

      const load = React.useCallback(async () => {
        try {
          const d = await api('discovered');
          setDiscovered(Array.isArray(d) ? d : []);
        } catch (e) {
          showMessage(`${e.code ?? 'LOAD_FAILED'}: ${e.message}`, 'error');
        }
      }, []); // eslint-disable-line react-hooks/exhaustive-deps

      React.useEffect(() => { load(); }, [load]);

      const systemPaths = new Set([
        home?.controlRoot,
        home?.sandboxWorkspacePath,
        home?.assistantWorkspacePath,
        home?.globalMemoryRoot,
      ].map(normalizePath).filter(Boolean));
      const assistantPrefix = home?.assistantWorkspacePath ? `${normalizePath(home.assistantWorkspacePath)}/` : null;
      const expertsPrefix = home?.globalMemoryRoot ? `${normalizePath(home.globalMemoryRoot)}/experts/` : null;
      const allItems = discovered ?? [];
      const userWorkspaces = allItems.filter((ws) => {
        const np = normalizePath(ws.path);
        if (systemPaths.has(np)) return false;
        if (assistantPrefix && np.startsWith(assistantPrefix)) return false;
        if (expertsPrefix && np.startsWith(expertsPrefix)) return false;
        return true;
      });
      const hiddenSystemCount = allItems.length - userWorkspaces.length;
      const adoptedCount = userWorkspaces.filter((w) => w.adopted).length;
      const unadoptedCount = userWorkspaces.length - adoptedCount;

      const query = search.trim().toLowerCase();
      const filtered = userWorkspaces.filter((ws) => {
        if (filterMode === 'adopted' && !ws.adopted) return false;
        if (filterMode === 'unadopted' && ws.adopted) return false;
        if (query) {
          const hay = `${ws.title ?? ''} ${ws.id ?? ''} ${ws.path ?? ''} ${ws.routingProfile ?? ''} ${(ws.routingAliases ?? []).join(' ')} ${(ws.routingTopics ?? []).join(' ')}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      const visibleUnadopted = filtered.filter((w) => !w.adopted);
      const allVisibleUnadoptedSelected = visibleUnadopted.length > 0
        && visibleUnadopted.every((w) => selectedIds.has(w.id));

      function toggleSelect(id) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      }

      function toggleSelectAllUnadopted() {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (allVisibleUnadoptedSelected) {
            for (const w of visibleUnadopted) next.delete(w.id);
          } else {
            for (const w of visibleUnadopted) next.add(w.id);
          }
          return next;
        });
      }

      async function adoptOne(ws) {
        setBusyId(ws.id);
        try {
          const res = await api('workspaces/adopt', { method: 'POST', body: { workspaceId: ws.id } });
          const msg = res?.routingProfile
            ? t('adoptDoneWithProfile').replace('{profile}', res.routingProfile)
            : t('adoptDone');
          showMessage(msg, 'ok');
          setSelectedIds((prev) => {
            if (!prev.has(ws.id)) return prev;
            const next = new Set(prev);
            next.delete(ws.id);
            return next;
          });
          await load();
          onChanged?.();
        } catch (e) {
          showMessage(`${e.code ?? 'FAILED'}: ${e.message}`, 'error');
        } finally {
          setBusyId(null);
        }
      }

      async function adoptBatch(targets) {
        if (targets.length === 0) return;
        setBatchAdopting(true);
        let okCount = 0;
        let failCount = 0;
        let lastError = null;
        for (const ws of targets) {
          try {
            await api('workspaces/adopt', { method: 'POST', body: { workspaceId: ws.id } });
            okCount += 1;
          } catch (e) {
            failCount += 1;
            lastError = e;
          }
        }
        setBatchAdopting(false);
        setSelectedIds(new Set());
        if (failCount === 0) {
          showMessage(t('adoptBatchDone').replace('{count}', String(okCount)), 'ok');
        } else {
          showMessage(`${t('adoptBatchPartial').replace('{ok}', String(okCount)).replace('{fail}', String(failCount))}${lastError ? ` (${lastError.message})` : ''}`, okCount > 0 ? 'warn' : 'error');
        }
        await load();
        onChanged?.();
      }

      async function unadopt(ws) {
        setBusyId(ws.id);
        try {
          await api('workspaces/unadopt', { method: 'POST', body: { workspaceId: ws.id } });
          showMessage(t('unadoptDone'), 'ok');
          await load();
          onChanged?.();
        } catch (e) {
          showMessage(`${e.code ?? 'FAILED'}: ${e.message}`, 'error');
        } finally {
          setBusyId(null);
        }
      }

      const selectedTargets = userWorkspaces.filter((w) => !w.adopted && selectedIds.has(w.id));

      return h('div', { 'data-testid': 'fleet-workspaces-view' }, [
        h('p', { key: 'desc', className: 'fleet-sub', style: { marginBottom: 12 } }, t('workspacesDesc')),
        h('div', { key: 'tb', className: 'fleet-toolbar' }, [
          h('div', { key: 'pills', className: 'fleet-pill-group' }, [
            [
              ['all', `${t('wsFilterAll')} (${userWorkspaces.length})`],
              ['adopted', `${t('wsFilterAdopted')} (${adoptedCount})`],
              ['unadopted', `${t('wsFilterUnadopted')} (${unadoptedCount})`],
            ].map(([mode, label]) => h('button', {
              key: mode, type: 'button', className: 'fleet-pill',
              'data-active': filterMode === mode ? 'true' : 'false',
              onClick: () => setFilterMode(mode),
            }, label)),
          ]),
          h('input', {
            key: 'search', className: 'fleet-input', style: { width: 'min(260px, 100%)', minHeight: 32 },
            placeholder: t('wsSearchPlaceholder'), value: search, 'data-testid': 'fleet-ws-search',
            onChange: (e) => setSearch(e.target.value),
          }),
        ]),

        visibleUnadopted.length > 0 || selectedTargets.length > 0 ? h('div', { key: 'batch', className: 'fleet-batch-bar' }, [
          h('label', { key: 'all', style: { display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' } }, [
            h('input', {
              key: 'ck', type: 'checkbox', checked: allVisibleUnadoptedSelected,
              disabled: visibleUnadopted.length === 0 || batchAdopting,
              'data-testid': 'fleet-ws-select-all', onChange: toggleSelectAllUnadopted,
            }),
            h('span', { key: 'lb' }, t('wsSelectAllUnadopted')),
            selectedTargets.length > 0 ? h(Chip, { key: 'cnt', tone: 'info' }, t('wsSelectedCount').replace('{count}', String(selectedTargets.length))) : null,
          ]),
          selectedTargets.length > 0 ? h('div', { key: 'acts', className: 'fleet-row' }, [
            h(Button, { key: 'clr', ghost: true, small: true, disabled: batchAdopting, onClick: () => setSelectedIds(new Set()) }, t('wsClearSelection')),
            h(Button, {
              key: 'go', primary: true, small: true, pending: batchAdopting,
              testid: 'fleet-ws-batch-adopt', onClick: () => adoptBatch(selectedTargets),
            }, t('wsBatchAdopt').replace('{count}', String(selectedTargets.length))),
          ]) : null,
        ]) : null,

        discovered === null
          ? h('p', { key: 'ld', className: 'fleet-sub' }, t('loading'))
          : userWorkspaces.length === 0
            ? h('div', { key: 'empty', className: 'fleet-empty-box', 'data-testid': 'fleet-home-empty' }, t('wsNone'))
            : filtered.length === 0
              ? h('div', { key: 'fempty', className: 'fleet-empty-box' }, t('wsFilterEmpty'))
              : h('div', { key: 'list', className: 'fleet-list-group' }, filtered.map((ws) => {
                const isSelected = !ws.adopted && selectedIds.has(ws.id);
                const isBusy = busyId === ws.id;
                const memChipText = ws.memoryEnabled
                  ? (ws.memoryDocCount > 0 ? t('memEnabledCountChip').replace('{count}', String(ws.memoryDocCount)) : t('memEnabledChip'))
                  : t('memDisabledChip');
                return h('div', {
                  key: ws.id, className: 'fleet-ws-row',
                  'data-selected': isSelected ? 'true' : 'false', 'data-testid': 'fleet-ws-row',
                }, [
                  !ws.adopted ? h('input', {
                    key: 'ck', type: 'checkbox', checked: isSelected,
                    onChange: () => toggleSelect(ws.id), style: { flexShrink: 0, cursor: 'pointer' },
                  }) : h('span', { key: 'sp', style: { width: 14, flexShrink: 0 } }),
                  h('div', { key: 'main', className: 'fleet-ws-main' }, [
                    h('div', { key: 't', className: 'fleet-row', style: { flexWrap: 'wrap' } }, [
                      h('strong', { key: 'n', style: { fontSize: 13.5 } }, ws.title || ws.id),
                      h(Chip, { key: 'ad', tone: ws.adopted ? 'active' : 'neutral' }, ws.adopted ? t('adoptedChip') : t('notAdoptedChip')),
                      ws.adopted || ws.memoryEnabled
                        ? h(Chip, { key: 'mem', tone: ws.memoryEnabled ? 'info' : 'neutral' }, memChipText)
                        : null,
                      ws.projectBotId ? h(Chip, { key: 'pb', tone: 'info' }, `@${ws.projectBotId}`) : null,
                      Array.isArray(ws.extraDirs) && ws.extraDirs.length > 0
                        ? h(Chip, {
                          key: 'edirs',
                          tone: 'neutral',
                          testid: 'fleet-ws-extra-dirs-chip',
                        }, t('wsExtraDirsChip').replace('{count}', String(ws.extraDirs.length)))
                        : null,
                    ]),
                    h('div', {
                      key: 'p',
                      className: 'fleet-ws-path',
                      title: Array.isArray(ws.extraDirs) && ws.extraDirs.length > 0
                        ? [ws.path, ...ws.extraDirs].filter(Boolean).join('\n')
                        : ws.path,
                    }, `${ws.path} · ${ws.sessionCount} ${t('wsSessions')}`),
                    ws.routingProfile ? h('div', { key: 'rp', className: 'fleet-muted', style: { marginTop: 2 } }, `${t('wsProfilePrefix')}: ${ws.routingProfile}`) : null,
                    (ws.routingAliases?.length > 0 || ws.routingTopics?.length > 0 || ws.routingModel || ws.routingTier)
                      ? h('div', { key: 'rt-meta', className: 'fleet-muted', style: { marginTop: 2 } }, (() => {
                        const wm = ws.routingModel;
                        let modelBadge = null;
                        if (wm?.mode === 'model' && wm.model?.model) {
                          modelBadge = `${t('wsRoutingModelPolicyLabel')}: ${wm.model.provider}/${wm.model.model}${wm.model.reasoningEffort ? ` (${wm.model.reasoningEffort})` : ''}`;
                        } else if (wm?.mode === 'profile' && wm.profileId) {
                          const pObj = (home?.modelRouting?.profiles ?? []).find((p) => p.id === wm.profileId);
                          modelBadge = `${t('wsRoutingModelPolicyLabel')}: ${pObj ? `${pObj.icon || '✨'} ${pObj.name}` : wm.profileId}`;
                        } else if (ws.routingTier) {
                          modelBadge = `${t('wsRoutingTierLabel')}: ${ws.routingTier}`;
                        }
                        return [
                          ws.routingAliases?.length > 0 ? `${t('wsAliasesPrefix')}: ${ws.routingAliases.join('、')}` : null,
                          ws.routingTopics?.length > 0 ? `${t('wsTopicsPrefix')}: ${ws.routingTopics.join('、')}` : null,
                          modelBadge,
                        ].filter(Boolean).join(' · ');
                      })())
                      : null,
                  ]),
                  h('div', { key: 'act', className: 'fleet-row', style: { flexShrink: 0 } }, [
                    h(Button, {
                      key: 'chat', small: true, ghost: true,
                      testid: 'fleet-ws-open-chat',
                      onClick: () => navigateToWorkspaceBlank(ws.id, '', showMessage),
                    }, t('wsOpenChatBtn')),
                    h(Button, {
                      key: 'rt-cfg', small: true, ghost: true,
                      testid: 'fleet-ws-routing-btn',
                      onClick: () => setRoutingTarget(ws),
                    }, t('wsRoutingBtn')),
                    ws.adopted ? h(Button, {
                      key: 'mi', small: true, ghost: ws.memoryEnabled,
                      testid: 'fleet-ws-init-memory', onClick: () => setMemoryTarget(ws),
                    }, ws.memoryEnabled ? t('memManageBtn') : t('memEnableBtn')) : null,
                    ws.adopted
                      ? h(Button, { key: 'un', small: true, ghost: true, pending: isBusy, testid: 'fleet-ws-unadopt', onClick: () => unadopt(ws) }, t('unadopt'))
                      : h(Button, { key: 'ad', small: true, primary: true, pending: isBusy, testid: 'fleet-ws-adopt', onClick: () => adoptOne(ws) }, t('adopt')),
                  ]),
                ]);
              })),

        hiddenSystemCount > 0 ? h('p', { key: 'sys', className: 'fleet-muted', style: { marginTop: 10 } },
          t('wsSystemCountNote').replace('{count}', String(hiddenSystemCount))) : null,

        memoryTarget ? h(MemoryInitModal, {
          key: 'mem-modal', t, target: memoryTarget,
          onClose: () => setMemoryTarget(null),
          onCompleted: async () => {
            setMemoryTarget(null);
            await load();
            onChanged?.();
          },
          showMessage,
        }) : null,

        routingTarget ? h(WorkspaceRoutingModal, {
          key: 'rt-modal', t, target: routingTarget,
          modelRouting: home?.modelRouting ?? null,
          catalog: home?.modelCatalog ?? null,
          onClose: () => setRoutingTarget(null),
          onSaved: async () => {
            setRoutingTarget(null);
            await load();
            onChanged?.();
          },
          showMessage,
        }) : null,
      ]);
    }

    // ---- 新建专家 Bot 弹窗 ----
    function CreateBotModal({ t, onClose, onCreated }) {
      const [name, setName] = React.useState('');
      const [description, setDescription] = React.useState('');
      const [instructions, setInstructions] = React.useState('');
      const [pending, setPending] = React.useState(false);
      const [error, setError] = React.useState(null);

      async function submit() {
        if (!name.trim()) return;
        setPending(true);
        setError(null);
        try {
          const res = await api('fleet-bots/create', {
            method: 'POST',
            body: { name: name.trim(), kind: 'expert', description: description.trim(), instructions: instructions.trim() },
          });
          onCreated?.(res.bot?.id ?? name.trim());
        } catch (e) {
          setError(e);
          setPending(false);
        }
      }

      return h(ModalDialog, {
        title: t('botCreateTitle'), small: true, pending, onClose, testid: 'fleet-bot-create-modal',
        footer: [
          h(Button, { key: 'cx', disabled: pending, onClick: onClose }, t('cancel')),
          h(Button, { key: 'ok', primary: true, pending, disabled: name.trim() === '', onClick: submit, testid: 'fleet-bot-create-submit' }, t('botCreateSubmit')),
        ],
      }, [
        error ? h(Banner, { key: 'e' }, `${error.code}: ${error.message}`) : null,
        h('div', { key: 'f1', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('botCreateName')),
          h('input', { key: 'in', className: 'fleet-input', value: name, placeholder: t('botCreateNamePlaceholder'), 'data-testid': 'fleet-bot-create-name', onChange: (e) => setName(e.target.value) }),
        ]),
        h('div', { key: 'f2', style: { marginBottom: 12 } }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('botCreateDesc')),
          h('input', { key: 'in', className: 'fleet-input', value: description, placeholder: t('botCreateDescPlaceholder'), 'data-testid': 'fleet-bot-create-desc', onChange: (e) => setDescription(e.target.value) }),
        ]),
        h('div', { key: 'f3' }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('botCreateInstructions')),
          h('textarea', { key: 'ta', className: 'fleet-textarea', style: { minHeight: 96 }, value: instructions, placeholder: t('botCreateInstructionsPlaceholder'), onChange: (e) => setInstructions(e.target.value) }),
        ]),
      ]);
    }

    // ---- Bot 中心 ----
    function BotCenter({ t, onChanged, showMessage }) {
      const [bots, setBots] = React.useState(null);
      const [kindFilter, setKindFilter] = React.useState('all');
      const [search, setSearch] = React.useState('');
      const [createOpen, setCreateOpen] = React.useState(false);
      const [memoryFor, setMemoryFor] = React.useState(null);
      const [memory, setMemory] = React.useState(null);
      const [memoryDraft, setMemoryDraft] = React.useState('');
      const [memoryKind, setMemoryKind] = React.useState('experience');
      const [filterKind, setFilterKind] = React.useState('all');
      const [showInactive, setShowInactive] = React.useState(false);
      const [editingId, setEditingId] = React.useState(null);
      const [editDraft, setEditDraft] = React.useState('');
      const [activeMemFile, setActiveMemFile] = React.useState(null);
      const [activeArchiveFile, setActiveArchiveFile] = React.useState(null);
      const [showArchives, setShowArchives] = React.useState(false);
      const [showLegacyEntries, setShowLegacyEntries] = React.useState(false);
      const [topPatches, setTopPatches] = React.useState([]);
      const [botProposals, setBotProposals] = React.useState([]);
      const [pending, setPending] = React.useState(false);
      const [editingProfileId, setEditingProfileId] = React.useState(null);
      const [profileDraft, setProfileDraft] = React.useState('');
      const [refreshingProfileId, setRefreshingProfileId] = React.useState(null);

      const load = React.useCallback(async () => {
        try {
          const [b, proposals] = await Promise.all([api('fleet-bots'), api('fleet-bot/create-proposals')]);
          const list = Array.isArray(b?.bots) ? b.bots : [];
          setBots(list);
          setBotProposals(Array.isArray(proposals?.proposals) ? proposals.proposals : []);
          const patchResults = await Promise.all(
            list.map((bot) => api(`fleet-bot/memory-patches?botId=${encodeURIComponent(bot.id)}`)
              .then((p) => (p?.patches ?? []).map((patch) => ({ ...patch, botName: bot.name, botId: bot.id })))
              .catch(() => [])),
          );
          setTopPatches(patchResults.flat());
        } catch (e) {
          showMessage(`${e.code ?? 'LOAD_FAILED'}: ${e.message}`, 'error');
        }
      }, []); // eslint-disable-line react-hooks/exhaustive-deps

      React.useEffect(() => { load(); }, [load]);

      async function run(fn, okText) {
        setPending(true);
        try {
          await fn();
          if (okText) showMessage(okText, 'ok');
          await load();
          onChanged?.();
        } catch (e) {
          showMessage(`${e.code ?? 'FAILED'}: ${e.message}`, 'error');
        } finally {
          setPending(false);
        }
      }

      async function openMemory(botId) {
        if (memoryFor === botId) {
          setMemoryFor(null);
          setMemory(null);
          setActiveMemFile(null);
          setActiveArchiveFile(null);
          setShowArchives(false);
          setShowLegacyEntries(false);
          return;
        }
        setMemoryFor(botId);
        setMemoryDraft('');
        setEditingId(null);
        setActiveArchiveFile(null);
        setShowArchives(false);
        setShowLegacyEntries(false);
        try {
          const m = await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`);
          setMemory(m);
          const firstFile = (m?.files ?? []).find((f) => f.name === 'AGENTS.md') ?? (m?.files ?? [])[0] ?? null;
          setActiveMemFile(firstFile?.name ?? null);
        } catch (e) {
          showMessage(`${e.code ?? 'FAILED'}: ${e.message}`, 'error');
        }
      }

      const copyPath = (text) => {
        if (!text) return;
        try {
          navigator.clipboard?.writeText(text);
          showMessage(t('memPathCopied'), 'ok');
        } catch {
          showMessage(text, 'ok');
        }
      };

      const addMemory = (botId) => run(async () => {
        await api('fleet-bot/memory/add', { method: 'POST', body: { botId, kind: memoryKind, content: memoryDraft.trim(), source: 'user' } });
        setMemory(await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`));
        setMemoryDraft('');
      }, t('memoryAdded'));

      const revokeMemory = (botId, entryId) => run(async () => {
        await api('fleet-bot/memory/revoke', { method: 'POST', body: { botId, entryId } });
        setMemory(await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`));
      }, t('memoryRevoked'));

      const deleteMemory = (botId, entryId) => run(async () => {
        await api('fleet-bot/memory/delete', { method: 'POST', body: { botId, entryId } });
        setMemory(await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`));
      }, t('memoryDeleted'));

      const restoreMemory = (botId, entryId) => run(async () => {
        await api('fleet-bot/memory/unrevoke', { method: 'POST', body: { botId, entryId } });
        setMemory(await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`));
      }, t('memoryRestored'));

      const saveMemoryEdit = (botId, entryId) => run(async () => {
        await api('fleet-bot/memory/update', { method: 'POST', body: { botId, entryId, content: editDraft } });
        setEditingId(null);
        setEditDraft('');
        setMemory(await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`));
      }, t('memoryUpdated'));

      const confirmBotProposal = (proposalId) => run(async () => {
        const result = await api('fleet-bot/create/confirm', { method: 'POST', body: { proposalId, userConfirmed: true } });
        showMessage(`${t('botProposalApplied')}：@${result.bot.id}`, 'ok');
        setBotProposals((prev) => prev.filter((p) => p.proposalId !== proposalId));
      });

      const rejectBotProposal = (proposalId) => run(async () => {
        await api('fleet-bot/create/reject', { method: 'POST', body: { proposalId } });
        setBotProposals((prev) => prev.filter((p) => p.proposalId !== proposalId));
      }, t('botProposalRejected'));

      const chatWith = async (botId) => {
        try {
          let status = await api(`fleet-bot/chat?botId=${encodeURIComponent(botId)}`);
          if (!status.supported) { showMessage(t('chatUnsupported'), 'error'); return; }
          if (!status.chatSessionId || status.exists === false) {
            status = await api('fleet-bot/chat/ensure', { method: 'POST', body: { botId } });
          }
          const targetSessionId = status.chatSessionId || status.sessionId;
          if (targetSessionId) {
            navigateToSession(targetSessionId, { workspaceId: status.workspaceId, workspaceName: status.botName, title: status.title }, showMessage);
          } else {
            showMessage(t('openSessionUnavailable'), 'error');
          }
        } catch (e) {
          showMessage(`${e.code ?? 'CHAT_FAILED'}: ${e.message}`, 'error');
        }
      };

      const dream = (botId) => run(async () => {
        const result = await api('fleet-bot/dream', { method: 'POST', body: { botId } });
        showMessage(result.message ?? t('dreamDone'), result.patchId ? 'warn' : 'ok');
        setMemory(await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`));
      });

      const applyPatch = (botId, patchId) => run(async () => {
        await api('fleet-bot/memory-patch/apply', { method: 'POST', body: { botId, patchId, userConfirmed: true } });
        setTopPatches((prev) => prev.filter((p) => p.patchId !== patchId));
        if (memoryFor === botId) setMemory(await api(`fleet-bot/memory?botId=${encodeURIComponent(botId)}`));
      }, t('patchApplied'));

      const rejectPatch = (botId, patchId) => run(async () => {
        await api('fleet-bot/memory-patch/reject', { method: 'POST', body: { botId, patchId } });
        setTopPatches((prev) => prev.filter((p) => p.patchId !== patchId));
      }, t('patchRejected'));

      const saveProjectProfile = (botId) => run(async () => {
        await api('fleet-bot/update', { method: 'POST', body: { botId, description: profileDraft.trim() } });
        setEditingProfileId(null);
        setProfileDraft('');
      }, t('botProfileSaved'));

      const refreshProjectProfile = async (bot) => {
        if (!bot?.workspaceId) return;
        setRefreshingProfileId(bot.id);
        try {
          const res = await api('workspaces/profile-refresh', { method: 'POST', body: { workspaceId: bot.workspaceId } });
          showMessage(res?.updated ? t('botProfileRefreshed') : t('botProfileNoMatch'), res?.updated ? 'ok' : 'warn');
          await load();
          onChanged?.();
        } catch (e) {
          showMessage(`${e.code ?? 'FAILED'}: ${e.message}`, 'error');
        } finally {
          setRefreshingProfileId(null);
        }
      };

      const allBots = bots ?? [];
      const query = search.trim().toLowerCase();
      const filteredBots = allBots.filter((bot) => {
        if (kindFilter !== 'all' && bot.kind !== kindFilter) return false;
        if (query) {
          const hay = `${bot.name} ${bot.id} ${bot.description ?? ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      return h('div', { 'data-testid': 'fleet-bot-center' }, [
        botProposals.length > 0 ? h('div', { key: 'proposals', 'data-testid': 'fleet-bot-proposals', style: { marginBottom: 14 } }, [
          h('h2', { key: 'ph', className: 'fleet-h2', style: { marginTop: 0 } }, `${t('botProposalSection')}（${botProposals.length}）`),
          botProposals.map((proposal) => h('div', { key: proposal.proposalId, className: 'fleet-card fleet-card-warn' }, [
            h('div', { key: 'pi', className: 'fleet-between' }, [
              h('div', { key: 'l', className: 'fleet-row' }, [
                h('strong', { key: 'n' }, proposal.name),
                proposal.expired ? h(Chip, { key: 'ex', tone: 'warn' }, t('proposalExpired')) : null,
              ]),
              proposal.createdAt ? h('span', { key: 't', className: 'fleet-muted', title: proposal.proposalId }, formatTime(proposal.createdAt, t)) : null,
            ]),
            proposal.description ? h('p', { key: 'd', className: 'fleet-sub', style: { marginTop: 4 } }, proposal.description) : null,
            (proposal.capabilities ?? []).length > 0 ? h('div', { key: 'c', className: 'fleet-row', style: { marginTop: 6 } },
              proposal.capabilities.map((cap) => h(Chip, { key: cap }, cap))) : null,
            (proposal.initialRules ?? []).length > 0 ? h('pre', { key: 'r', className: 'fleet-pre', style: { marginTop: 6, color: T.label2 } },
              proposal.initialRules.map((rule, idx) => `${idx + 1}. ${rule}`).join('\n')) : null,
            h('div', { key: 'pa', className: 'fleet-row', style: { marginTop: 10 } }, [
              h(Button, { key: 'ok', primary: true, small: true, pending, testid: `fleet-bot-confirm-${proposal.proposalId}`, onClick: () => confirmBotProposal(proposal.proposalId) }, t('botProposalConfirm')),
              h(Button, { key: 'no', small: true, pending, testid: `fleet-bot-reject-${proposal.proposalId}`, onClick: () => rejectBotProposal(proposal.proposalId) }, t('patchReject')),
            ]),
          ])),
        ]) : null,

        topPatches.length > 0 ? h('div', { key: 'top-patches', 'data-testid': 'fleet-top-patches', style: { marginBottom: 14 } }, [
          h('h2', { key: 'ph', className: 'fleet-h2', style: { marginTop: 0 } }, `${t('patchSection')}（${topPatches.length}）`),
          topPatches.map((patch) => h('div', { key: patch.patchId, className: 'fleet-card fleet-card-warn' }, [
            h('div', { key: 'pi', className: 'fleet-between' }, [
              h('div', { key: 'l', className: 'fleet-row' }, [
                h('strong', { key: 'b' }, `@${patch.botName ?? patch.botId}`),
                patch.expired ? h(Chip, { key: 'ex', tone: 'warn' }, t('proposalExpired')) : null,
              ]),
              h('span', { key: 's', className: 'fleet-muted' },
                `${patch.sourceType === 'task' ? t('patchSrc_task') : patch.sourceType === 'dream' ? t('patchSrc_dream') : t('patchSrc_user')}${patch.ref ? ` · ${patch.ref}` : ''}`),
            ]),
            (patch.proposals ?? []).map((p, idx) => h('div', { key: `${patch.patchId}-p${idx}`, className: 'fleet-question-box' }, [
              `${t(`patchAction_${p.action}`)}${p.kind ? ` · ${t(`memKind_${p.kind}`)}` : ''}：${p.content ?? p.note ?? p.entryId ?? ''}`,
            ])),
            h('div', { key: 'pa', className: 'fleet-row', style: { marginTop: 10 } }, [
              h(Button, { key: 'ok', primary: true, small: true, pending, testid: `fleet-top-patch-apply-${patch.patchId}`, onClick: () => applyPatch(patch.botId, patch.patchId) }, t('patchApply')),
              h(Button, { key: 'no', small: true, pending, onClick: () => rejectPatch(patch.botId, patch.patchId) }, t('patchReject')),
            ]),
          ])),
        ]) : null,

        h('div', { key: 'tb', className: 'fleet-toolbar' }, [
          h('div', { key: 'pills', className: 'fleet-pill-group' }, [
            [['all', t('botFilterAll')], ['project', t('botFilterProject')], ['expert', t('botFilterExpert')]].map(([k, label]) => h('button', {
              key: k, type: 'button', className: 'fleet-pill', 'data-active': kindFilter === k ? 'true' : 'false',
              onClick: () => setKindFilter(k),
            }, label)),
          ]),
          h('div', { key: 'right', className: 'fleet-row' }, [
            h('input', {
              key: 'search', className: 'fleet-input', style: { width: 'min(220px, 100%)', minHeight: 32 },
              placeholder: t('botSearchPlaceholder'), value: search, onChange: (e) => setSearch(e.target.value),
            }),
            h(Button, { key: 'add', primary: true, small: true, testid: 'fleet-bot-create-open', onClick: () => setCreateOpen(true) }, `+ ${t('botCreateOpen')}`),
          ]),
        ]),

        bots === null
          ? h('p', { key: 'ld', className: 'fleet-sub' }, t('loading'))
          : filteredBots.length === 0
            ? h('div', { key: 'empty', className: 'fleet-empty-box' }, t('botNoneNew'))
            : h('div', { key: 'bot-list' }, filteredBots.map((bot) => {
              const isExpanded = memoryFor === bot.id;
              return h('div', { key: bot.id, className: 'fleet-card' }, [
                h('div', { key: 'r1', className: 'fleet-between' }, [
                  h('div', { key: 'l', style: { minWidth: 0, flex: 1 } }, [
                    h('div', { key: 't', className: 'fleet-row' }, [
                      h('strong', { key: 'n', style: { fontSize: 14 } }, `@${bot.name}`),
                      bot.id !== bot.name ? h('span', { key: 'id', className: 'fleet-muted fleet-mono' }, bot.id) : null,
                      h(Chip, { key: 'k', tone: bot.kind === 'project' ? 'info' : 'active' }, bot.kind === 'project' ? t('projectBotLabel') : t('expertBotLabel')),
                    ]),
                    bot.kind === 'project'
                      ? (editingProfileId === bot.id
                        ? h('div', { key: 'pe', className: 'fleet-row', style: { marginTop: 6 } }, [
                          h('input', { key: 'in', className: 'fleet-input', style: { flex: 1, minHeight: 30 }, value: profileDraft, placeholder: t('botProfilePlaceholder'), onChange: (e) => setProfileDraft(e.target.value) }),
                          h(Button, { key: 'sv', small: true, primary: true, pending, onClick: () => saveProjectProfile(bot.id) }, t('saveMemory')),
                          h(Button, { key: 'cc', small: true, ghost: true, onClick: () => { setEditingProfileId(null); setProfileDraft(''); } }, t('cancel')),
                        ])
                        : h('div', { key: 'pd', style: { marginTop: 4 } }, [
                          h('p', { key: 'd', className: 'fleet-sub', style: { margin: 0 } },
                            bot.description && !/^项目 Bot：自动生成，负责/.test(bot.description) ? bot.description : t('botProfileEmpty')),
                          h('div', { key: 'pacts', className: 'fleet-row', style: { marginTop: 4, flexWrap: 'wrap' } }, [
                            h(Button, {
                              key: 'ed', small: true, ghost: true,
                              onClick: () => {
                                setEditingProfileId(bot.id);
                                setProfileDraft(bot.description && !/^项目 Bot：自动生成，负责/.test(bot.description) ? bot.description : '');
                              },
                            }, t('botProfileEditBtn')),
                            bot.workspaceId ? h(Button, {
                              key: 'rf', small: true, ghost: true, pending: refreshingProfileId === bot.id,
                              testid: `fleet-bot-profile-refresh-${bot.id}`, onClick: () => refreshProjectProfile(bot),
                            }, t('botProfileRefreshBtn')) : null,
                            h('span', { key: 'ph', className: 'fleet-muted' }, t('botProfileHint')),
                          ]),
                        ]))
                      : (bot.description ? h('p', { key: 'd', className: 'fleet-sub', style: { marginTop: 4 } }, bot.description) : null),
                  ]),
                  h('div', { key: 'acts', className: 'fleet-row', style: { flexShrink: 0 } }, [
                    h(Button, { key: 'mb', small: true, testid: `fleet-bot-memory-${bot.id}`, onClick: () => openMemory(bot.id) },
                      isExpanded ? t('memoryHide') : t('memoryLabel')),
                    isExpanded ? h(Button, { key: 'db', small: true, pending, testid: `fleet-bot-dream-${bot.id}`, onClick: () => dream(bot.id) }, t('dreamButton')) : null,
                    h(Button, { key: 'chat', small: true, primary: true, testid: `fleet-bot-chat-${bot.id}`, onClick: () => chatWith(bot.id) },
                      bot.kind === 'project' ? t('openProjectChatButton') : t('chatButton')),
                  ]),
                ]),
                isExpanded ? h('div', { key: 'mem', style: { marginTop: 12, paddingTop: 12, borderTop: `1px solid ${T.border1}` } }, [
                  memory === null ? h('p', { key: 'ld', className: 'fleet-sub' }, t('loading')) : (() => {
                    const isDirBacked = ['directory-memory', 'workspace-memory', 'expert-memory'].includes(memory.source);
                    const legacyList = isDirBacked ? (memory.legacyEntries ?? []) : (memory.memory?.entries ?? []);
                    const renderLegacyBlock = () => [
                      h('div', { key: 'flt', className: 'fleet-between', style: { marginBottom: 10 }, 'data-testid': 'fleet-memory-filter' }, [
                        h('div', { key: 'pills', className: 'fleet-pill-group' }, [
                          ['all', 'rule', 'profile', 'experience', 'belief'].map((k) => h('button', {
                            key: k, type: 'button', className: 'fleet-pill',
                            'data-active': filterKind === k ? 'true' : 'false',
                            onClick: () => setFilterKind(k), 'data-testid': `fleet-memory-filter-${k}`,
                          }, k === 'all' ? t('memFilterAll') : t(`memKind_${k}`))),
                        ]),
                        h('div', { key: 'rt', className: 'fleet-row' }, [
                          h('span', { key: 'cnt', className: 'fleet-muted' }, `${t('memoryCount')}: ${legacyList.length}`),
                          h('label', { key: 'ia', style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: T.label2, cursor: 'pointer' } }, [
                            h('input', { type: 'checkbox', checked: showInactive, onChange: (e) => setShowInactive(e.target.checked), 'data-testid': 'fleet-memory-show-inactive' }),
                            t('showInactiveMemories'),
                          ]),
                        ]),
                      ]),
                      (() => {
                        const visible = legacyList.filter((entry) => {
                          if (filterKind !== 'all' && entry.kind !== filterKind) return false;
                          if (!showInactive && (entry.revokedAt !== null || entry.supersededBy !== null)) return false;
                          return true;
                        });
                        if (legacyList.length === 0) return h('div', { key: 'em', className: 'fleet-empty-box', 'data-testid': 'fleet-memory-empty' }, t('memoryEmpty'));
                        if (visible.length === 0) return h('div', { key: 'em-f', className: 'fleet-empty-box', 'data-testid': 'fleet-memory-filter-empty' }, t('memoryEmpty'));
                        return visible.map((entry) => {
                          const isWorkspaceEntry = entry.source?.type === 'workspace';
                          const formattedTime = formatTime(entry.createdAt, t);
                          const srcType = entry.source?.type ?? 'legacy';
                          const srcLabel = t(`memSrc_${srcType}`);
                          return h('div', { key: entry.id, className: `fleet-card${entry.conflictsWith?.length > 0 ? ' fleet-card-warn' : ''}`, style: { padding: '10px 12px', background: T.bgBase } }, [
                            h('div', { key: 'er', className: 'fleet-between' }, [
                              h('div', { key: 'l', className: 'fleet-row' }, [
                                h(Chip, { key: 'k', tone: entry.revokedAt ? 'error' : 'info' }, t(`memKind_${entry.kind}`)),
                                entry.scope === 'private' ? h(Chip, { key: 'sc' }, t('memScopePrivate')) : null,
                                entry.revokedAt ? h(Chip, { key: 'rv', tone: 'error' }, t('memoryRevokedChip')) : null,
                                entry.dormantAt ? h(Chip, { key: 'dm', tone: 'warn' }, t('memDormantChip')) : null,
                                entry.supersededBy ? h(Chip, { key: 'sp', tone: 'warn' }, t('memSupersededChip')) : null,
                                entry.conflictsWith?.length > 0 ? h(Chip, { key: 'cf', tone: 'error' }, t('memConflictChip')) : null,
                                h('span', { key: 'src', className: 'fleet-muted' }, `${srcLabel}${entry.source?.ref ? ` · ${entry.source.ref}` : ''}${formattedTime ? ` · ${formattedTime}` : ''}`),
                              ]),
                              !isWorkspaceEntry ? h('div', { key: 'r', className: 'fleet-row' }, [
                                entry.revokedAt ? h(Button, { key: 'rsb', small: true, pending, testid: `fleet-memory-restore-${entry.id}`, onClick: () => restoreMemory(bot.id, entry.id) }, t('restoreMemory')) : null,
                                !entry.revokedAt ? h(Button, { key: 'rvb', small: true, ghost: true, pending, onClick: () => revokeMemory(bot.id, entry.id) }, t('revokeMemory')) : null,
                                !entry.revokedAt && editingId !== entry.id ? h(Button, { key: 'edb', small: true, ghost: true, pending, testid: `fleet-memory-edit-${entry.id}`, onClick: () => { setEditingId(entry.id); setEditDraft(entry.content); } }, t('editMemory')) : null,
                                h(Button, { key: 'dlb', small: true, danger: true, pending, onClick: () => deleteMemory(bot.id, entry.id) }, t('deleteMemory')),
                              ]) : null,
                            ]),
                            editingId === entry.id
                              ? h('div', { key: 'ec-edit', className: 'fleet-row', style: { marginTop: 8 } }, [
                                h('input', { className: 'fleet-input', style: { flex: 1 }, 'data-testid': `fleet-memory-edit-input-${entry.id}`, value: editDraft, onChange: (e) => setEditDraft(e.target.value) }),
                                h(Button, { key: 'sv', primary: true, small: true, pending, disabled: editDraft.trim() === '' || editDraft === entry.content, testid: `fleet-memory-edit-save-${entry.id}`, onClick: () => saveMemoryEdit(bot.id, entry.id) }, t('saveMemory')),
                                h(Button, { key: 'cc', small: true, onClick: () => { setEditingId(null); setEditDraft(''); } }, t('cancel')),
                              ])
                              : h('div', { key: 'ec', className: 'fleet-pre', style: { marginTop: 6 } }, entry.content),
                          ]);
                        });
                      })(),
                      !isDirBacked ? h('div', { key: 'add', className: 'fleet-row', style: { marginTop: 10 } }, [
                        h('select', { key: 'kind', className: 'fleet-select', style: { flex: 'none', width: 136 }, value: memoryKind, 'data-testid': 'fleet-memory-kind', onChange: (e) => setMemoryKind(e.target.value) },
                          ['rule', 'profile', 'experience', 'belief'].map((k) => h('option', { key: k, value: k }, t(`memKind_${k}`)))),
                        h('input', { key: 'in', className: 'fleet-input', style: { flex: 1 }, 'data-testid': 'fleet-memory-input', placeholder: t('memoryAddPlaceholder'), value: memoryDraft, onChange: (e) => setMemoryDraft(e.target.value) }),
                        h(Button, { key: 'ab', primary: true, pending, disabled: memoryDraft.trim() === '', testid: 'fleet-memory-add', onClick: () => addMemory(bot.id) }, t('memoryAddButton')),
                      ]) : null,
                    ];

                    if (!isDirBacked) return renderLegacyBlock();

                    const dirPath = memory.workspacePath || memory.expertMemoryPath || '';
                    const isKnowledge = memory.template === 'knowledge' || bot.kind === 'expert';
                    const allFiles = Array.isArray(memory.files) ? memory.files : [];
                    const archives = Array.isArray(memory.archives) ? memory.archives : [];
                    const archivesCount = memory.episodesCount ?? archives.length ?? 0;
                    const docDisplayName = (f) => {
                      const clean = f.name.replace(/^\.memory\//, '');
                      return f.label ? `${f.label} (${clean})` : clean;
                    };

                    return [
                      h('div', { key: 'dir-mem', 'data-testid': `fleet-layered-memory-${bot.id}`, style: { marginBottom: 8 } }, [
                        h('div', { key: 'hdr', className: 'fleet-between', style: { marginBottom: 8, gap: 8, flexWrap: 'wrap' } }, [
                          h('div', { key: 'l', className: 'fleet-row', style: { flexWrap: 'wrap' } }, [
                            h(Chip, { key: 'tpl', tone: isKnowledge ? 'active' : 'info' }, isKnowledge ? t('templateKnowledgeChip') : t('templateProjectChip')),
                            h('span', { key: 'hint', className: 'fleet-muted' }, isKnowledge ? t('memExpertLayeredNote') : t('memWorkspaceReadonlyNote')),
                          ]),
                          h('div', { key: 'r', className: 'fleet-row' }, [
                            dirPath ? h(Button, { key: 'cp', small: true, ghost: true, onClick: () => copyPath(dirPath) }, t('memCopyPath')) : null,
                            h(Button, { key: 'open-sidebar', small: true, primary: true, onClick: () => chatWith(bot.id) }, t('memOpenInSessionSidebar')),
                          ]),
                        ]),
                        dirPath ? h('div', { key: 'path', className: 'fleet-muted fleet-mono', style: { fontSize: 11, marginBottom: 8, wordBreak: 'break-all' } }, dirPath) : null,
                        allFiles.length > 0 ? h('div', { key: 'fbox', style: { marginBottom: 10 } }, [
                          h('div', { key: 'ftabs', className: 'fleet-pill-group', style: { marginBottom: 8, flexWrap: 'wrap' } },
                            allFiles.map((f) => h('button', {
                              key: f.name, type: 'button', className: 'fleet-pill',
                              'data-active': (activeMemFile ?? allFiles[0]?.name) === f.name ? 'true' : 'false',
                              'data-testid': `fleet-mem-file-${bot.id}-${f.name}`, onClick: () => setActiveMemFile(f.name),
                            }, `${docDisplayName(f)} · ${f.lines}`))),
                          (() => {
                            const curFile = allFiles.find((f) => f.name === activeMemFile) ?? allFiles[0];
                            if (!curFile) return null;
                            return h('div', { key: 'fbody', style: { padding: 10, borderRadius: 8, border: `1px solid ${T.border1}`, background: T.bgBase } }, [
                              h('div', { key: 'fbar', className: 'fleet-between', style: { marginBottom: 6 } }, [
                                h('span', { key: 'fn', className: 'fleet-muted fleet-mono', style: { fontSize: 11 } }, curFile.name),
                                h('span', { key: 'ro', className: 'fleet-muted', style: { fontSize: 11 } }, t('memQuickPeekHint')),
                              ]),
                              h('pre', { key: 'pre', className: 'fleet-pre', style: { maxHeight: 240, overflowY: 'auto', margin: 0 } }, curFile.content ?? ''),
                            ]);
                          })(),
                        ]) : h('div', { key: 'nof', className: 'fleet-empty-box', style: { marginBottom: 10 } }, t('memoryEmpty')),
                        h('div', { key: 'arbox', style: { padding: '8px 10px', borderRadius: 8, border: `1px solid ${T.border1}`, background: T.bgBase } }, [
                          h('div', { key: 'arhdr', className: 'fleet-between' }, [
                            h('span', { key: 'arl', className: 'fleet-muted' }, t('memArchivesHeader').replace('{count}', String(archivesCount))),
                            archivesCount > 0 ? h(Button, {
                              key: 'artgl', small: true, ghost: true, testid: `fleet-mem-archives-toggle-${bot.id}`,
                              onClick: () => {
                                const next = !showArchives;
                                setShowArchives(next);
                                if (next && !activeArchiveFile && archives[0]) setActiveArchiveFile(archives[0].name);
                              },
                            }, showArchives ? t('memoryHide') : t('memArchivesExpand')) : null,
                          ]),
                          archivesCount === 0
                            ? h('div', { key: 'arempty', className: 'fleet-muted', style: { fontSize: 11, marginTop: 4 } }, t('memArchiveEmptyHint'))
                            : showArchives ? h('div', { key: 'arlist', style: { marginTop: 8 } }, [
                              h('div', { key: 'arpills', className: 'fleet-pill-group', style: { marginBottom: 8, flexWrap: 'wrap' } },
                                archives.map((af) => h('button', {
                                  key: af.name, type: 'button', className: 'fleet-pill',
                                  'data-active': (activeArchiveFile ?? archives[0]?.name) === af.name ? 'true' : 'false',
                                  onClick: () => setActiveArchiveFile(af.name),
                                }, `${af.fileName ?? af.name}${af.lines != null ? ` · ${af.lines}` : ''}`))),
                              (() => {
                                const curAr = archives.find((af) => af.name === activeArchiveFile) ?? archives[0];
                                return curAr ? h('pre', { key: 'arpre', className: 'fleet-pre', style: { maxHeight: 200, overflowY: 'auto', margin: 0 } }, curAr.content ?? '') : null;
                              })(),
                            ]) : null,
                        ]),
                        legacyList.length > 0 ? h('div', { key: 'legacy-wrap', style: { marginTop: 10 } }, [
                          h(Button, { key: 'ltgl', small: true, ghost: true, onClick: () => setShowLegacyEntries((v) => !v) },
                            t('memLegacyDrawerTitle').replace('{count}', String(legacyList.length))),
                          showLegacyEntries ? h('div', { key: 'lbody', style: { marginTop: 8 } }, renderLegacyBlock()) : null,
                        ]) : null,
                      ]),
                    ];
                  })(),
                ]) : null,
              ]);
            })),

        createOpen ? h(CreateBotModal, {
          key: 'create-modal', t, onClose: () => setCreateOpen(false),
          onCreated: async (id) => {
            setCreateOpen(false);
            showMessage(t('botCreateSuccess').replace('{id}', id), 'ok');
            await load();
            onChanged?.();
          },
        }) : null,
      ]);
    }

    // ---- 修改存储路径弹窗 ----
    function EditPathsModal({ t, home, onClose, onSaved, showMessage }) {
      const [globalRoot, setGlobalRoot] = React.useState(home?.globalMemoryRoot ?? '');
      const [pending, setPending] = React.useState(false);
      const [error, setError] = React.useState(null);

      async function save() {
        setPending(true);
        setError(null);
        try {
          await api('bootstrap/confirm', {
            method: 'POST',
            body: { globalMemoryRoot: globalRoot.trim(), userConfirmed: true },
          });
          showMessage(t('settingsPathsUpdated'), 'ok');
          onSaved?.();
        } catch (e) {
          setError(e);
          setPending(false);
        }
      }

      return h(ModalDialog, {
        title: t('settingsEditPathsTitle'), small: true, pending, onClose,
        footer: [
          h(Button, { key: 'cx', disabled: pending, onClick: onClose }, t('cancel')),
          h(Button, { key: 'ok', primary: true, pending, onClick: save }, t('settingSaveButton')),
        ],
      }, [
        error ? h(Banner, { key: 'e' }, `${error.code}: ${error.message}`) : null,
        h('div', { key: 'g' }, [
          h('label', { key: 'l', className: 'fleet-kv-label', style: { display: 'block', marginBottom: 4 } }, t('initGlobalMemoryLabel')),
          h('input', { key: 'in', className: 'fleet-input', value: globalRoot, onChange: (e) => setGlobalRoot(e.target.value) }),
        ]),
      ]);
    }

    // ---- 设置页 ----
    function encodeModelSlot(slot) {
      if (!slot || !slot.provider || !slot.model) return '';
      return JSON.stringify({
        provider: slot.provider,
        model: slot.model,
        ...(slot.reasoningEffort ? { reasoningEffort: slot.reasoningEffort } : {}),
      });
    }

    function decodeModelSlot(raw) {
      if (!raw) return null;
      try {
        const obj = JSON.parse(raw);
        if (obj && obj.provider && obj.model) {
          return obj.reasoningEffort
            ? { provider: obj.provider, model: obj.model, reasoningEffort: obj.reasoningEffort }
            : { provider: obj.provider, model: obj.model };
        }
      } catch { /* ignore */ }
      return null;
    }

    function buildModelSlotOptions(catalog, currentSlot, defaultLabel) {
      const opts = [{ value: '', label: defaultLabel }];
      const seen = new Set(['']);
      const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
      for (const g of groups) {
        for (const m of g.models ?? []) {
          const baseVal = encodeModelSlot({ provider: g.provider, model: m.model });
          if (baseVal && !seen.has(baseVal)) {
            seen.add(baseVal);
            opts.push({ value: baseVal, label: `${g.provider} / ${m.name || m.model}` });
          }
          for (const eff of m.efforts ?? []) {
            const effVal = encodeModelSlot({ provider: g.provider, model: m.model, reasoningEffort: eff });
            if (effVal && !seen.has(effVal)) {
              seen.add(effVal);
              opts.push({ value: effVal, label: `${g.provider} / ${m.name || m.model} (${eff})` });
            }
          }
        }
      }
      const curVal = encodeModelSlot(currentSlot);
      if (curVal && !seen.has(curVal)) {
        opts.push({
          value: curVal,
          label: `${currentSlot.provider} / ${currentSlot.model}${currentSlot.reasoningEffort ? ` (${currentSlot.reasoningEffort})` : ''}`,
        });
      }
      return opts;
    }

    function SettingsCard({ t, home, wsCounts, onNavigate, onChanged, showMessage }) {
      const [settings, setSettings] = React.useState(null);
      const [router, setRouter] = React.useState(null);
      const [routingStatus, setRoutingStatus] = React.useState(null);
      const [pending, setPending] = React.useState(false);
      const [testingRoute, setTestingRoute] = React.useState(false);
      const [testInput, setTestInput] = React.useState('');
      const [testResult, setTestResult] = React.useState(null);
      const [editPathsOpen, setEditPathsOpen] = React.useState(false);
      const [editingProfile, setEditingProfile] = React.useState(null); // null | { mode: 'new' } | { mode: 'edit', profile }
      const [quickPickProfile, setQuickPickProfile] = React.useState(null); // profile object for 2-second model swap
      const [sensitiveDraft, setSensitiveDraft] = React.useState('');
      const [ignoredDraft, setIgnoredDraft] = React.useState('');
      const [rulesDraft, setRulesDraft] = React.useState('');
      const [advancedOpen, setAdvancedOpen] = React.useState(false);
      const [assistantStatus, setAssistantStatus] = React.useState(null);
      const [dreamRunning, setDreamRunning] = React.useState(false);
      const [smartSyncRunning, setSmartSyncRunning] = React.useState(false);
      const [dreamReviewPending, setDreamReviewPending] = React.useState(false);
      const [proHelpOpen, setProHelpOpen] = React.useState(false);
      const [dreamAdvancedOpen, setDreamAdvancedOpen] = React.useState(false);
      const [dreamHistoryOpen, setDreamHistoryOpen] = React.useState(false);
      const [dreamHistoryIdx, setDreamHistoryIdx] = React.useState(0);
      const [rollbackBusyKey, setRollbackBusyKey] = React.useState('');
      const [dreamPrompts, setDreamPrompts] = React.useState(null);
      const [customMemoryDraft, setCustomMemoryDraft] = React.useState('');
      const [customAgentTaskDraft, setCustomAgentTaskDraft] = React.useState('');
      const [standardPromptModalOpen, setStandardPromptModalOpen] = React.useState(false);
      const [customMemoryEditorOpen, setCustomMemoryEditorOpen] = React.useState(false);
      const [customTaskEditorOpen, setCustomTaskEditorOpen] = React.useState(false);
      const [hardForgetOpen, setHardForgetOpen] = React.useState(false);
      const [forgottenData, setForgottenData] = React.useState(null);
      const [forgetQuery, setForgetQuery] = React.useState('');
      const [forgetBusy, setForgetBusy] = React.useState(false);
      const [browserNotifPerm, setBrowserNotifPerm] = React.useState(() => getBrowserNotificationPermission());
      const [webhookOpen, setWebhookOpen] = React.useState(false);
      const [testingWebNotif, setTestingWebNotif] = React.useState(false);
      const [testingWebhook, setTestingWebhook] = React.useState(false);
      const [assistantDraft, setAssistantDraft] = React.useState({
        model: { mode: 'auto' },
        proactivity: { enabled: false, quietHours: '23:00-08:00', cadence: 'off', nudgeEnabled: true },
        notifications: {
          browserEnabled: true,
          soundEnabled: true,
          dueReminders: true,
          delegationAlerts: true,
          sessionWaitingAlerts: true,
          sessionDoneAlerts: true,
          webhookUrl: '',
          webhookEvents: ['due', 'delegation', 'waiting'],
        },
      });
      const DEFAULT_MA = {
        enabled: false,
        presetHint: null,
        model: { mode: 'follow_assistant', profileId: null, slot: null, nightlyOverride: null },
        schedule: {
          daytimeIdleEnabled: true,
          idleMinutes: 25,
          cooldownMinutes: 180,
          nightlyEnabled: true,
          nightlyTriggerMode: 'scheduled',
          nightlyTime: '02:00',
          catchUpOnWake: true,
          quietHours: '23:00-08:00',
        },
        scopes: {
          assistantMemory: true,
          workspaceMemory: true,
          autoArchiveEpisodes: true,
          allowDecisionsAppend: false,
          inboxPrep: true,
          periodicReview: 'off',
          nudgeEnabled: true,
        },
        budget: {
          skipIfNoDelta: true,
          maxWorkspacesPerRun: 5,
          maxSessionsPerRun: 15,
          minSessionTurnsForEpisode: 3,
        },
        gitSync: {
          smartRepoSyncEnabled: false,
          personalMemoryMode: 'commit',
          workspaceDefaultMode: 'commit',
          dirtyRepoPolicy: 'commit_memory',
          excludeEpisodesOnPush: false,
          commitMessagePrefix: 'chore(memory):',
        },
        customAgentTask: {
          schedule: 'nightly_only',
        },
        workspacePolicies: {},
      };
      const [maDraft, setMaDraft] = React.useState(DEFAULT_MA);
      const [mrDraft, setMrDraft] = React.useState({
        routerEnabled: true,
        routerModelMode: 'auxiliary',
        routerModel: null,
        minChars: 6,
        tieringEnabled: false,
        defaultModel: { mode: 'dsh' },
        profiles: [],
        tiers: { fast: null, standard: null, deep: null },
        workspaceModels: {},
        workspaceTiers: {},
        workspaceRouting: {},
      });

      const load = React.useCallback(async () => {
        try {
          const [s, r, ms, as, dp] = await Promise.all([
            api('settings'),
            api('router'),
            api('model-routing/status').catch(() => null),
            api('assistant/status').catch(() => null),
            api('assistant/dream-prompts').catch(() => null),
          ]);
          setSettings(s ?? null);
          setRouter(r ?? null);
          setRoutingStatus(ms ?? null);
          setAssistantStatus(as ?? null);
          setDreamPrompts(dp ?? null);
        } catch (e) {
          showMessage(`${e.code ?? 'LOAD_FAILED'}: ${e.message}`, 'error');
        }
      }, []); // eslint-disable-line react-hooks/exhaustive-deps

      React.useEffect(() => { load(); }, [load]);

      const savedSensitive = (settings?.settings?.sensitivePaths ?? []).join(', ');
      const savedIgnored = (settings?.settings?.ignoredWorkspacePaths ?? []).join(', ');
      const savedRules = (settings?.settings?.routingRules ?? []).join('\n');
      const savedMr = settings?.settings?.modelRouting ?? {
        routerEnabled: true,
        routerModelMode: 'auxiliary',
        routerModel: null,
        minChars: 6,
        tieringEnabled: false,
        defaultModel: { mode: 'dsh' },
        profiles: [],
        tiers: { fast: null, standard: null, deep: null },
        workspaceModels: {},
        workspaceTiers: {},
        workspaceRouting: {},
      };
      const savedAssistant = settings?.settings?.assistant ?? {
        model: { mode: 'auto' },
        proactivity: { enabled: false, quietHours: '23:00-08:00', cadence: 'off', nudgeEnabled: true },
        notifications: {
          browserEnabled: true,
          soundEnabled: true,
          dueReminders: true,
          delegationAlerts: true,
          sessionWaitingAlerts: true,
          sessionDoneAlerts: true,
          webhookUrl: '',
          webhookEvents: ['due', 'delegation', 'waiting'],
        },
      };
      const savedMa = settings?.settings?.memoryAutomation ?? DEFAULT_MA;
      const savedAssistantKey = JSON.stringify(savedAssistant);
      const savedMaKey = JSON.stringify(savedMa);
      const savedMrKey = JSON.stringify(savedMr);
      const savedCustomMemory = typeof dreamPrompts?.customMemoryPrompt === 'string' ? dreamPrompts.customMemoryPrompt : '';
      const savedCustomAgentTask = typeof dreamPrompts?.customAgentTaskPrompt === 'string' ? dreamPrompts.customAgentTaskPrompt : '';
      React.useEffect(() => {
        setSensitiveDraft(savedSensitive);
        setIgnoredDraft(savedIgnored);
      }, [savedSensitive, savedIgnored]);
      React.useEffect(() => {
        setRulesDraft(savedRules);
        setMrDraft(JSON.parse(savedMrKey));
        setAssistantDraft(JSON.parse(savedAssistantKey));
        setMaDraft(JSON.parse(savedMaKey));
      }, [savedRules, savedMrKey, savedAssistantKey, savedMaKey]);
      React.useEffect(() => {
        setCustomMemoryDraft(savedCustomMemory);
        setCustomAgentTaskDraft(savedCustomAgentTask);
      }, [savedCustomMemory, savedCustomAgentTask]);

      const listsDirty = sensitiveDraft !== savedSensitive || ignoredDraft !== savedIgnored;
      const routingDirty = rulesDraft !== savedRules
        || JSON.stringify(mrDraft) !== savedMrKey
        || JSON.stringify(assistantDraft) !== savedAssistantKey
        || JSON.stringify(maDraft) !== savedMaKey;
      const customDreamPromptsDirty = customMemoryDraft !== savedCustomMemory
        || customAgentTaskDraft !== savedCustomAgentTask;
      const anyDirty = routingDirty || listsDirty || customDreamPromptsDirty;

      async function run(fn, okText) {
        setPending(true);
        try {
          await fn();
          if (okText) showMessage(okText, 'ok');
          await load();
          onChanged?.();
        } catch (e) {
          showMessage(`${e.code ?? 'FAILED'}: ${e.message}`, 'error');
        } finally {
          setPending(false);
        }
      }

      const setFlag = (body, okText) => run(() => api('settings', { method: 'POST', body }), okText);
      const splitList = (text) => String(text).split(/[\n,，]+/).map((x) => x.trim()).filter(Boolean);
      const splitLines = (text) => String(text).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      const saveAllPending = () => run(async () => {
        if (customDreamPromptsDirty) {
          await api('assistant/dream-prompts', {
            method: 'POST',
            body: {
              customMemoryPrompt: customMemoryDraft,
              customAgentTaskPrompt: customAgentTaskDraft,
            },
          });
        }
        if (routingDirty || listsDirty) {
          const body = {};
          if (routingDirty) {
            body.routingRules = splitLines(rulesDraft);
            body.modelRouting = mrDraft;
            body.assistant = assistantDraft;
            body.memoryAutomation = maDraft;
          }
          if (listsDirty) {
            body.sensitivePaths = splitList(sensitiveDraft);
            body.ignoredWorkspacePaths = splitList(ignoredDraft);
          }
          await api('settings', { method: 'POST', body });
        }
      }, t('settingSaved'));
      const discardAllPending = () => {
        setSensitiveDraft(savedSensitive);
        setIgnoredDraft(savedIgnored);
        setRulesDraft(savedRules);
        setMrDraft(JSON.parse(savedMrKey));
        setAssistantDraft(JSON.parse(savedAssistantKey));
        setMaDraft(JSON.parse(savedMaKey));
        setCustomMemoryDraft(savedCustomMemory);
        setCustomAgentTaskDraft(savedCustomAgentTask);
      };

      // 档案卡片快捷改动直接落盘，避免点完弹窗保存还要再拉到底部点一次保存
      const persistModelRoutingPatch = (nextMr, okText = t('settingSaved'), nextAssistant = null) => {
        setMrDraft(nextMr);
        if (nextAssistant) setAssistantDraft(nextAssistant);
        return run(
          () => api('settings', {
            method: 'POST',
            body: {
              routingRules: splitLines(rulesDraft),
              modelRouting: nextMr,
              assistant: nextAssistant ?? assistantDraft,
              memoryAutomation: maDraft,
            },
          }),
          okText,
        );
      };

      async function runTestRouter() {
        setTestingRoute(true);
        setTestResult(null);
        try {
          const res = await api('model-routing/test', { method: 'POST', body: testInput.trim() ? { text: testInput.trim() } : {} });
          setTestResult(res);
        } catch (e) {
          setTestResult({ ok: false, result: { kind: 'assistant', routerError: e.message }, diagnosis: e.message });
        } finally {
          setTestingRoute(false);
        }
      }

      const catalog = routingStatus?.catalog ?? home?.modelCatalog ?? null;
      const effectiveRouter = routingStatus?.effectiveRouterModel ?? null;
      const lastDiag = routingStatus?.lastDiagnostic ?? null;
      const profiles = Array.isArray(mrDraft.profiles) ? mrDraft.profiles : [];
      const activeProfiles = profiles.filter((p) => p && p.enabled !== false && p.provider && p.model);
      const defaultModelCfg = mrDraft.defaultModel ?? { mode: 'dsh' };

      function handleSaveProfile({ profile: nextProfile, setAsDefault }) {
        const list = profiles.slice();
        const idx = list.findIndex((p) => p.id === nextProfile.id);
        if (idx >= 0) list[idx] = nextProfile;
        else list.push(nextProfile);

        let nextDefault = defaultModelCfg;
        if (setAsDefault && nextProfile.provider && nextProfile.model) {
          nextDefault = { mode: 'profile', profileId: nextProfile.id };
        } else if (nextDefault.mode === 'profile' && nextDefault.profileId === nextProfile.id && (!setAsDefault || !nextProfile.provider || !nextProfile.model)) {
          nextDefault = { mode: 'dsh' };
        }
        const hadAnyActive = activeProfiles.length > 0;
        const nowHasActive = list.some((p) => p.enabled !== false && p.provider && p.model);
        const nextMr = {
          ...mrDraft,
          profiles: list,
          defaultModel: nextDefault,
          tieringEnabled: (!hadAnyActive && nowHasActive) ? true : mrDraft.tieringEnabled,
        };
        setEditingProfile(null);
        persistModelRoutingPatch(nextMr, t('profileSavedToast'));
      }

      function handleQuickModelSwap(targetProfile, nextSlot) {
        const list = profiles.map((p) => (p.id === targetProfile.id
          ? {
            ...p,
            provider: nextSlot?.provider ?? null,
            model: nextSlot?.model ?? null,
            ...(nextSlot?.reasoningEffort ? { reasoningEffort: nextSlot.reasoningEffort } : { reasoningEffort: undefined }),
          }
          : p));
        let nextDefault = defaultModelCfg;
        if (nextDefault.mode === 'profile' && nextDefault.profileId === targetProfile.id && !nextSlot) {
          nextDefault = { mode: 'dsh' };
        }
        const hadAnyActive = activeProfiles.length > 0;
        const nowHasActive = list.some((p) => p.enabled !== false && p.provider && p.model);
        const nextMr = {
          ...mrDraft,
          profiles: list,
          defaultModel: nextDefault,
          tieringEnabled: (!hadAnyActive && nowHasActive) ? true : mrDraft.tieringEnabled,
        };
        setQuickPickProfile(null);
        persistModelRoutingPatch(nextMr, t('profileSavedToast'));
      }

      function handleSetDefaultProfile(profileId) {
        const nextMr = {
          ...mrDraft,
          defaultModel: { mode: 'profile', profileId },
        };
        persistModelRoutingPatch(nextMr, t('defaultModelLockedToast'));
      }

      function handleDeleteProfile(profileId) {
        const list = profiles.filter((p) => p.id !== profileId);
        let nextDefault = defaultModelCfg;
        if (nextDefault.mode === 'profile' && nextDefault.profileId === profileId) {
          nextDefault = { mode: 'dsh' };
        }
        const nextWsModels = { ...(mrDraft.workspaceModels ?? {}) };
        for (const [wsId, wm] of Object.entries(nextWsModels)) {
          if (wm?.mode === 'profile' && wm.profileId === profileId) delete nextWsModels[wsId];
        }
        const nextMr = {
          ...mrDraft,
          profiles: list,
          defaultModel: nextDefault,
          workspaceModels: nextWsModels,
        };
        const nextAssistant = assistantDraft?.model?.mode === 'profile' && assistantDraft.model.profileId === profileId
          ? { ...assistantDraft, model: { mode: 'auto' } }
          : null;
        persistModelRoutingPatch(nextMr, t('profileDeletedToast'), nextAssistant);
      }

      const agentsStateText = router == null
        ? '—'
        : router.agentsVersion === router.agentsDocCurrent
          ? t('agentsDocCurrent')
          : router.agentsVersion == null
            ? t('agentsDocMissing')
            : t('agentsDocOutdated');

      return h('div', { 'data-testid': 'fleet-settings-view', className: 'fleet-settings-view' }, [
        h('div', { key: 'ws-sum', className: 'fleet-card fleet-between', style: { marginTop: 4 } }, [
          h('div', { key: 'l' }, [
            h('div', { key: 't', style: { fontWeight: 600, fontSize: 14 } }, t('settingsWorkspaceSummaryTitle')),
            h('div', { key: 'd', className: 'fleet-sub', style: { marginTop: 2 } },
              wsCounts ? t('settingsWorkspaceSummaryText').replace('{adopted}', String(wsCounts.adopted)).replace('{total}', String(wsCounts.total)) : '—'),
          ]),
          h(Button, { key: 'go', small: true, onClick: () => onNavigate?.('workspaces') }, `${t('settingsWorkspaceManage')} →`),
        ]),

        h('h2', { key: 'h-prefs', className: 'fleet-h2' }, t('settingsPrefsSection')),
        h('div', { key: 'set', className: 'fleet-card', 'data-testid': 'fleet-settings' }, [
          h('div', { key: 'r0', className: 'fleet-setting-row' }, [
            h('div', { key: 'l' }, [
              h('div', { key: 't', style: { fontSize: 13.5, fontWeight: 500 } }, t('settingDefaultHomeScreen')),
              h('div', { key: 'h', className: 'fleet-muted' }, t('settingDefaultHomeScreenHint')),
            ]),
            h(Switch, {
              key: 'sw',
              checked: settings?.settings?.defaultHomeScreen !== false,
              disabled: pending,
              testid: 'fleet-setting-default-home',
              onChange: (checked) => setFlag({ defaultHomeScreen: checked }, t('settingSaved')),
            }),
          ]),
        ]),

        h('div', { key: 'h-mr', className: 'fleet-between', style: { margin: '20px 0 10px' } }, [
          h('h2', { key: 't', className: 'fleet-h2', style: { margin: 0 } }, t('settingsRoutingSection')),
          h(Button, {
            key: 'test', small: true, pending: testingRoute,
            disabled: routingStatus?.llmAvailable === false,
            testid: 'fleet-routing-test-btn',
            onClick: runTestRouter,
          }, testingRoute ? t('routingTesting') : t('routingTestBtn')),
        ]),
        h('div', { key: 'mr-card', className: 'fleet-card', 'data-testid': 'fleet-routing-settings' }, (() => {
          const routerSlot = mrDraft.routerModel ?? null;
          const tieringOn = mrDraft.tieringEnabled === true;
          const wsPinnedCount = Object.keys(mrDraft.workspaceModels ?? {}).length;
          const advCount = splitLines(rulesDraft).length + wsPinnedCount;

          const defMode = defaultModelCfg?.mode || 'dsh';
          const defProfile = defMode === 'profile' ? profiles.find((p) => p.id === defaultModelCfg.profileId) : null;
          const isFallbackLocked = Boolean(
            (defMode === 'profile' && defProfile?.provider && defProfile?.model)
            || (defMode === 'model' && defaultModelCfg.model?.provider && defaultModelCfg.model?.model),
          );

          return [
            // 1. 总开关
            h('div', { key: 'en-row', className: 'fleet-setting-row', style: { marginBottom: 12 } }, [
              h('div', { key: 'l' }, [
                h('div', { key: 't', style: { fontSize: 13.5, fontWeight: 600 } }, t('routingEnabledLabel')),
                h('div', { key: 'h', className: 'fleet-muted' },
                  routingStatus?.llmAvailable === false ? t('routingLlmUnavailableHint') : t('routingEnabledHint')),
              ]),
              h(Switch, {
                key: 'sw',
                checked: mrDraft.routerEnabled !== false,
                disabled: pending,
                testid: 'fleet-setting-router-enabled',
                onChange: (checked) => setMrDraft((prev) => ({ ...prev, routerEnabled: checked })),
              }),
            ]),

            // 2. 顶部双列核心配置：路由判断模型 + Fleet 兜底默认模型
            h('div', { key: 'top-grid', className: 'fleet-routing-top-grid' }, [
              // 左盒：路由判断模型（统一选择器：DSH 辅助模型 / 档案快填 / 任意具体模型）
              h('div', { key: 'rt-box', className: 'fleet-routing-box' }, (() => {
                const routerMode = mrDraft.routerModelMode === 'custom' ? 'custom' : 'auxiliary';
                const resolvedAux = routingStatus?.resolvedRouterModel ?? effectiveRouter ?? null;
                const resolvedSource = routingStatus?.routerModelSource ?? null;
                return [
                  h('div', { key: 'hd', className: 'fleet-between', style: { marginBottom: 2, gap: 6 } }, [
                    h('span', { key: 'l', style: { fontSize: 13, fontWeight: 600 } }, t('routingRouterModelLabel')),
                    routerMode === 'auxiliary' && resolvedSource === 'dsh-auxiliary'
                      ? h(Chip, { key: 'aux-bg', tone: 'active' }, t('routingRouterAuxBadge'))
                      : null,
                  ]),
                  h('div', { key: 'h', className: 'fleet-muted', style: { marginBottom: 8, fontSize: 11.5 } },
                    routerMode === 'auxiliary' ? t('routingRouterAuxHint') : t('routingRouterModelHint')),
                  h(UnifiedModelPickerTrigger, {
                    key: 'ump',
                    t,
                    catalog,
                    profiles,
                    profileAsSlot: true,
                    strategies: [
                      {
                        key: 'auxiliary',
                        icon: '⚡',
                        label: t('routingRouterModeAux'),
                        desc: t('routingRouterAuxHint'),
                      },
                    ],
                    value: routerMode === 'custom' && routerSlot
                      ? { kind: 'model', slot: routerSlot }
                      : { kind: 'strategy', key: 'auxiliary' },
                    disabled: pending,
                    testid: 'fleet-setting-router-model',
                    pickerTitle: t('routingRouterModelLabel'),
                    placeholder: t('routingRouterModeAux'),
                    onChange: (next) => {
                      if (!next || next.kind === 'strategy') {
                        setMrDraft((prev) => ({ ...prev, routerModelMode: 'auxiliary' }));
                      } else if (next.kind === 'model') {
                        setMrDraft((prev) => ({ ...prev, routerModelMode: 'custom', routerModel: next.slot }));
                      }
                    },
                  }),
                  resolvedAux ? h('div', { key: 'eff', className: 'fleet-muted', style: { marginTop: 6, fontSize: 11.5 } },
                    `${t('routingEffectiveModel')}: ${resolvedAux.provider}/${resolvedAux.model}`) : null,
                  lastDiag && lastDiag.ok === false ? h('div', { key: 'diag', className: 'fleet-muted', style: { marginTop: 3, fontSize: 11.5, color: T.warnLabel } },
                    t('routingLastErrorNote').replace('{err}', String(lastDiag.code || lastDiag.error || 'error'))) : null,
                ];
              })()),

              // 右盒：Fleet 兜底默认模型（统一选择器：跟随 DSH / 绑定档案 / 任意具体模型）
              h('div', { key: 'def-box', className: 'fleet-routing-box', 'data-testid': 'fleet-setting-default-model' }, [
                h('div', { key: 'hd', className: 'fleet-between', style: { marginBottom: 2, gap: 6 } }, [
                  h('span', { key: 'l', style: { fontSize: 13, fontWeight: 600 } }, t('defaultModelLabel')),
                  isFallbackLocked
                    ? h(Chip, { key: 'st', tone: 'active' }, t('defaultModelLockedBadge'))
                    : h(Chip, { key: 'st', tone: 'warn' }, t('defaultModelDshBadge')),
                ]),
                h('div', { key: 'h', className: 'fleet-muted', style: { marginBottom: 8, fontSize: 11.5 } }, t('defaultModelHint')),
                h(UnifiedModelPickerTrigger, {
                  key: 'ump',
                  t,
                  catalog,
                  profiles,
                  strategies: [
                    { key: 'dsh', icon: '🔧', label: t('defaultModelModeDsh') },
                  ],
                  value: defMode === 'profile' && defaultModelCfg.profileId
                    ? { kind: 'profile', profileId: defaultModelCfg.profileId }
                    : (defMode === 'model' && defaultModelCfg.model
                      ? { kind: 'model', slot: defaultModelCfg.model }
                      : { kind: 'strategy', key: 'dsh' }),
                  disabled: pending,
                  testid: 'fleet-default-model-picker',
                  pickerTitle: t('defaultModelLabel'),
                  placeholder: t('defaultModelModeDsh'),
                  onChange: (next) => {
                    if (!next || next.kind === 'strategy') {
                      setMrDraft((prev) => ({ ...prev, defaultModel: { mode: 'dsh' } }));
                    } else if (next.kind === 'profile') {
                      setMrDraft((prev) => ({ ...prev, defaultModel: { mode: 'profile', profileId: next.profileId } }));
                    } else if (next.kind === 'model') {
                      setMrDraft((prev) => ({ ...prev, defaultModel: { mode: 'model', model: next.slot } }));
                    }
                  },
                }),
                !isFallbackLocked ? h('div', {
                  key: 'dsh-note',
                  className: 'fleet-muted',
                  style: { marginTop: 6, fontSize: 11.5, lineHeight: 1.45 },
                }, activeProfiles.length > 0 ? t('defaultModelDshWarnHasProfiles') : t('defaultModelDshWarnEmpty')) : null,
              ]),
            ]),

            // 2.2 新建对话选模型顺序说明条（紧跟默认兜底模型之后，不再错放到后台整理下方）
            h('div', { key: 'prio', className: 'fleet-priority-strip', style: { marginTop: 12 } }, [
              h('span', { key: 't', style: { fontWeight: 600, color: T.label } }, t('routingPriorityLabel')),
              h('span', { key: 'v' }, t('routingPriorityChain')),
            ]),

            // 2.5 个人助理思考模型（统一选择器：自动 / 跟随 DSH / 绑定档案 / 任意具体模型）
            (() => {
              const asstModelCfg = assistantDraft?.model ?? { mode: 'auto' };
              const asstMode = asstModelCfg.mode || 'auto';
              const asstBoundProfile = asstMode === 'profile'
                ? profiles.find((p) => p.id === asstModelCfg.profileId)
                : null;
              const asstAutoProfile = asstMode === 'auto'
                ? (profiles.find((p) => p.id === 'deep' && p.enabled !== false && p.provider && p.model)
                  ?? profiles.find((p) => p.id === 'standard' && p.enabled !== false && p.provider && p.model)
                  ?? null)
                : null;
              const asstBadgeTone = (asstMode === 'model' && asstModelCfg.model?.provider && asstModelCfg.model?.model)
                || (asstMode === 'profile' && asstBoundProfile?.provider && asstBoundProfile?.model)
                ? 'active'
                : (asstMode === 'dsh' ? 'neutral' : 'info');
              const asstBadgeText = asstBadgeTone === 'active'
                ? t('assistantModelBadgeLocked')
                : (asstMode === 'dsh' ? t('assistantModelBadgeDsh') : t('assistantModelBadgeAuto'));
              return h('div', {
                key: 'asst-box',
                className: 'fleet-routing-box',
                'data-testid': 'fleet-setting-assistant-model',
                style: { marginTop: 12 },
              }, [
                h('div', { key: 'hd', className: 'fleet-between', style: { marginBottom: 2, gap: 6 } }, [
                  h('span', { key: 'l', style: { fontSize: 13, fontWeight: 600 } }, t('assistantModelLabel')),
                  h(Chip, { key: 'st', tone: asstBadgeTone }, asstBadgeText),
                ]),
                h('div', { key: 'h', className: 'fleet-muted', style: { marginBottom: 8, fontSize: 11.5 } }, t('assistantModelHint')),
                h(UnifiedModelPickerTrigger, {
                  key: 'ump',
                  t,
                  catalog,
                  profiles,
                  strategies: [
                    {
                      key: 'auto',
                      icon: '✨',
                      label: t('assistantModelModeAuto'),
                      desc: asstAutoProfile
                        ? `${asstAutoProfile.icon || '🧠'} ${asstAutoProfile.name} (${asstAutoProfile.provider}/${asstAutoProfile.model})`
                        : t('assistantModelAutoDetail'),
                    },
                    { key: 'dsh', icon: '🔧', label: t('assistantModelModeDsh') },
                  ],
                  value: asstMode === 'profile' && asstModelCfg.profileId
                    ? { kind: 'profile', profileId: asstModelCfg.profileId }
                    : (asstMode === 'model' && asstModelCfg.model
                      ? { kind: 'model', slot: asstModelCfg.model }
                      : { kind: 'strategy', key: asstMode === 'dsh' ? 'dsh' : 'auto' }),
                  disabled: pending,
                  testid: 'fleet-assistant-model-picker',
                  pickerTitle: t('assistantModelLabel'),
                  placeholder: t('assistantModelModeAuto'),
                  onChange: (next) => {
                    if (!next || next.kind === 'strategy') {
                      setAssistantDraft((prev) => ({ ...prev, model: { mode: next?.key === 'dsh' ? 'dsh' : 'auto' } }));
                    } else if (next.kind === 'profile') {
                      setAssistantDraft((prev) => ({ ...prev, model: { mode: 'profile', profileId: next.profileId } }));
                    } else if (next.kind === 'model') {
                      setAssistantDraft((prev) => ({ ...prev, model: { mode: 'model', model: next.slot } }));
                    }
                  },
                }),
                asstMode === 'auto' ? h('div', { key: 'auto-note', className: 'fleet-muted', style: { marginTop: 6, fontSize: 11.5, lineHeight: 1.45 } },
                  asstAutoProfile
                    ? `${t('routingEffectiveModel')}: ${asstAutoProfile.icon || '🧠'} ${asstAutoProfile.name} (${asstAutoProfile.provider}/${asstAutoProfile.model})`
                    : t('assistantModelAutoDetail')) : null,
              ]);
            })(),

            // 2.6 自动记忆整理、专用模型、夜间调度与多设备 Git 同步设置
            (() => {
              const ma = maDraft ?? DEFAULT_MA;
              const maModel = ma.model ?? DEFAULT_MA.model;
              const maSched = ma.schedule ?? DEFAULT_MA.schedule;
              const maScopes = ma.scopes ?? DEFAULT_MA.scopes;
              const maBudget = ma.budget ?? DEFAULT_MA.budget;
              const maGit = ma.gitSync ?? DEFAULT_MA.gitSync;
              const maCustomTask = ma.customAgentTask ?? DEFAULT_MA.customAgentTask;
              const proEnabled = ma.enabled === true;
              const proCadence = maScopes.periodicReview || 'off';
              const lastDreamSummary = assistantStatus?.state?.lastDreamSummary || '';
              const lastDreamAt = assistantStatus?.state?.lastDreamAt || '';
              const statusLine = lastDreamAt
                ? `${t('assistantProactivityLastPrefix')}${lastDreamSummary || lastDreamAt}`
                : t('assistantProactivityNeverDreamed');

              const patchMa = (mutator) => {
                setMaDraft((prev) => {
                  const base = prev ?? DEFAULT_MA;
                  const next = mutator(base);
                  setAssistantDraft((aPrev) => ({
                    ...aPrev,
                    proactivity: {
                      ...(aPrev?.proactivity ?? {}),
                      enabled: next.enabled === true,
                      quietHours: next.schedule?.quietHours ?? '23:00-08:00',
                      idleMinutes: next.schedule?.idleMinutes ?? 25,
                      cooldownMinutes: next.schedule?.cooldownMinutes ?? 180,
                      cadence: next.scopes?.periodicReview ?? 'off',
                      nudgeEnabled: next.scopes?.nudgeEnabled !== false,
                    },
                  }));
                  return next;
                });
              };
              const updateSched = (patch) => patchMa((prev) => ({ ...prev, presetHint: null, schedule: { ...(prev.schedule ?? DEFAULT_MA.schedule), ...patch } }));
              const updateScopes = (patch) => patchMa((prev) => ({ ...prev, presetHint: null, scopes: { ...(prev.scopes ?? DEFAULT_MA.scopes), ...patch } }));
              const updateBudget = (patch) => patchMa((prev) => ({ ...prev, presetHint: null, budget: { ...(prev.budget ?? DEFAULT_MA.budget), ...patch } }));
              const updateGit = (patch) => patchMa((prev) => ({ ...prev, presetHint: null, gitSync: { ...(prev.gitSync ?? DEFAULT_MA.gitSync), ...patch } }));
              const updateDreamModel = (patch) => patchMa((prev) => ({ ...prev, presetHint: null, model: { ...(prev.model ?? DEFAULT_MA.model), ...patch } }));
              const updateCustomTask = (patch) => patchMa((prev) => ({ ...prev, customAgentTask: { ...(prev.customAgentTask ?? DEFAULT_MA.customAgentTask), ...patch } }));

              const applyPreset = (presetKey) => {
                const presets = assistantStatus?.presets ?? null;
                const localPresets = {
                  saver: {
                    enabled: false,
                    model: { mode: 'auxiliary', profileId: null, slot: null, nightlyOverride: null },
                    schedule: { ...DEFAULT_MA.schedule, daytimeIdleEnabled: false, nightlyEnabled: false, catchUpOnWake: false },
                    scopes: { ...DEFAULT_MA.scopes, autoArchiveEpisodes: false, inboxPrep: false },
                    budget: { ...DEFAULT_MA.budget, maxWorkspacesPerRun: 3, maxSessionsPerRun: 10 },
                    gitSync: { ...DEFAULT_MA.gitSync, personalMemoryMode: 'commit', workspaceDefaultMode: 'commit' },
                  },
                  balanced: {
                    enabled: true,
                    model: { mode: 'follow_assistant', profileId: null, slot: null, nightlyOverride: null },
                    schedule: { ...DEFAULT_MA.schedule, daytimeIdleEnabled: true, nightlyEnabled: true, nightlyTriggerMode: 'scheduled', nightlyTime: '02:00', catchUpOnWake: true },
                    scopes: { ...DEFAULT_MA.scopes, assistantMemory: true, workspaceMemory: true, autoArchiveEpisodes: true, allowDecisionsAppend: false, inboxPrep: true },
                    budget: { ...DEFAULT_MA.budget, maxWorkspacesPerRun: 5, maxSessionsPerRun: 15 },
                    gitSync: { ...DEFAULT_MA.gitSync, personalMemoryMode: 'commit', workspaceDefaultMode: 'commit' },
                  },
                  multi_device: {
                    enabled: true,
                    model: { mode: 'follow_assistant', profileId: null, slot: null, nightlyOverride: null },
                    schedule: { ...DEFAULT_MA.schedule, daytimeIdleEnabled: true, nightlyEnabled: true, nightlyTriggerMode: 'quiet_idle', nightlyTime: '02:00', catchUpOnWake: true },
                    scopes: { ...DEFAULT_MA.scopes, assistantMemory: true, workspaceMemory: true, autoArchiveEpisodes: true, allowDecisionsAppend: false, inboxPrep: true },
                    budget: { ...DEFAULT_MA.budget, maxWorkspacesPerRun: 8, maxSessionsPerRun: 20 },
                    gitSync: { ...DEFAULT_MA.gitSync, personalMemoryMode: 'sync', workspaceDefaultMode: 'sync' },
                  },
                };
                const picked = (presets && presets[presetKey]) || localPresets[presetKey];
                if (!picked) return;
                patchMa((prev) => ({
                  ...prev,
                  ...picked,
                  presetHint: presetKey,
                  customAgentTask: prev.customAgentTask ?? DEFAULT_MA.customAgentTask,
                  workspacePolicies: prev.workspacePolicies ?? {},
                }));
                showMessage(t('memAutoPresetAppliedToast'), 'info');
              };

              const recentDreams = Array.isArray(assistantStatus?.state?.recentDreams) ? assistantStatus.state.recentDreams : [];
              const safeHistoryIdx = recentDreams.length > 0 ? Math.min(dreamHistoryIdx, recentDreams.length - 1) : 0;
              const selectedDream = recentDreams[safeHistoryIdx] || null;
              const fmtDreamAt = (iso) => {
                if (!iso) return '';
                const d = new Date(iso);
                if (!Number.isFinite(d.getTime())) return String(iso).slice(5, 16);
                const mm = String(d.getMonth() + 1).padStart(2, '0');
                const dd = String(d.getDate()).padStart(2, '0');
                const hh = String(d.getHours()).padStart(2, '0');
                const mi = String(d.getMinutes()).padStart(2, '0');
                return `${mm}-${dd} ${hh}:${mi}`;
              };
              const fmtGitSyncLabel = (status, reason, commitHash) => {
                const statusMap = {
                  synced: t('memAutoGitStatusSynced'),
                  committed: t('memAutoGitStatusCommitted'),
                  committed_local_only: t('memAutoGitStatusCommittedLocal'),
                  committed_push_failed: t('memAutoGitStatusPushFailed'),
                  push_failed: t('memAutoGitStatusPushFailed'),
                  dirty_write_only: t('memAutoGitStatusDirtyWriteOnly'),
                  write_only: t('memAutoGitStatusWriteOnly'),
                  detached_write_only: t('memAutoGitStatusDetached'),
                  skipped_git_op: t('memAutoGitStatusSkippedGitOp'),
                  skipped_dirty: t('memAutoGitStatusSkippedDirty'),
                  skipped_diverged: t('memAutoGitStatusSkippedDiverged'),
                  skipped_pull_failed: t('memAutoGitStatusPullFailed'),
                  pulled_no_changes: t('memAutoGitStatusPulledNoChanges'),
                  no_changes: t('memAutoGitStatusNoChanges'),
                };
                const reasonMap = {
                  git_rebase_in_progress: t('memAutoGitReasonRebase'),
                  git_merge_in_progress: t('memAutoGitReasonMerge'),
                  git_cherry_pick_in_progress: t('memAutoGitReasonCherryPick'),
                  dirty_repo_no_commit: t('memAutoGitReasonDirtyNoCommit'),
                  dirty_repo_skipped: t('memAutoGitReasonDirtySkipped'),
                  dirty_repo_behind_remote: t('memAutoGitReasonDirtyBehind'),
                  dirty_repo_diverged: t('memAutoGitReasonDirtyDiverged'),
                  remote_diverged: t('memAutoGitReasonDiverged'),
                  rebase_conflict: t('memAutoGitReasonRebaseConflict'),
                  no_upstream_remote: t('memAutoGitReasonNoUpstream'),
                  fetch_failed: t('memAutoGitReasonFetchFailed'),
                };
                const base = statusMap[status] || status || '';
                const detail = reason && reasonMap[reason] ? reasonMap[reason] : '';
                const hashPart = commitHash ? ` ${commitHash}` : '';
                if (detail && detail !== base && (status === 'skipped_git_op' || status === 'committed_local_only' || status === 'skipped_diverged')) {
                  return `${base}（${detail}）${hashPart}`;
                }
                return `${base}${hashPart}`;
              };
              const runDreamNow = async () => {
                if (dreamRunning) return;
                setDreamRunning(true);
                try {
                  const res = await api('assistant/dream', { method: 'POST', body: { force: true, allowNudge: false } });
                  if (res?.skipped) {
                    const msg = res.reason === 'no_delta'
                      ? t('assistantProactivityDreamNoDeltaToast')
                      : t('assistantProactivityDreamSkippedToast').replace('{reason}', res.reason || 'skipped');
                    showMessage(msg, 'info');
                  } else {
                    showMessage(t('assistantProactivityDreamDoneToast').replace('{summary}', res?.summary || 'ok'), 'ok');
                    setDreamHistoryIdx(0);
                    setDreamHistoryOpen(true);
                  }
                  await load();
                } catch (e) {
                  showMessage(`${e.code ?? 'DREAM_FAILED'}: ${e.message}`, 'error');
                } finally {
                  setDreamRunning(false);
                }
              };
              const runSmartSyncNow = async () => {
                if (smartSyncRunning) return;
                setSmartSyncRunning(true);
                try {
                  const res = await api('git/smart-sync', { method: 'POST', body: { force: true } });
                  if (res?.skipped) {
                    const msg = res.reason === 'all_repos_synced'
                      ? t('memAutoSmartSyncAllClean')
                      : t('assistantProactivityDreamSkippedToast').replace('{reason}', res.reason || 'skipped');
                    showMessage(msg, 'info');
                  } else if (res?.dispatched && res.sessionId) {
                    showMessage(t('memAutoSmartSyncDispatched').replace('{n}', String(res.repoCount || 1)), 'ok');
                    navigateToSession(res.sessionId, {
                      workspaceId: res.workspaceId,
                      workspaceName: res.workspaceName,
                      title: `🔄 Git 智能同步（${res.repoCount || 1}）`,
                    }, showMessage);
                  }
                  await load();
                } catch (e) {
                  showMessage(`${e.code ?? 'SMART_SYNC_FAILED'}: ${e.message}`, 'error');
                } finally {
                  setSmartSyncRunning(false);
                }
              };
              const rollbackConsolidation = async (payload, key) => {
                if (rollbackBusyKey) return;
                setRollbackBusyKey(key);
                try {
                  await api('assistant/dream/rollback', { method: 'POST', body: payload });
                  showMessage(t('memAutoRollbackDone'), 'ok');
                  await load();
                } catch (e) {
                  showMessage(`${e.code ?? 'ROLLBACK_FAILED'}: ${e.message}`, 'error');
                } finally {
                  setRollbackBusyKey('');
                }
              };
              const openDreamReviewDraft = async (rec) => {
                if (!rec || dreamReviewPending) return;
                setDreamReviewPending(true);
                try {
                  const lines = [t('assistantDreamReviewDraftHeader')];
                  const staleList = Array.isArray(rec.staleMemoryNotes) ? rec.staleMemoryNotes.slice(0, 5) : [];
                  const inboxList = Array.isArray(rec.inboxItems) ? rec.inboxItems.slice(0, 3) : [];
                  const blindList = Array.isArray(rec.blindspotNotes) ? rec.blindspotNotes.slice(0, 3) : [];
                  if (staleList.length > 0) {
                    lines.push('', t('assistantDreamReviewDraftStale'), ...staleList.map((x) => `- ${x}`));
                  }
                  if (inboxList.length > 0) {
                    lines.push('', t('assistantDreamReviewDraftInbox'), ...inboxList.map((x) => `- ${x}`));
                  }
                  if (blindList.length > 0) {
                    lines.push('', t('assistantDreamReviewDraftBlindspots'), ...blindList.map((x) => `- ${x}`));
                  }
                  const res = await api('launch', {
                    method: 'POST',
                    body: {
                      useAssistant: true,
                      text: lines.join('\n'),
                      draftOnly: true,
                    },
                  });
                  if (res?.mode === 'session' && res.sessionId) {
                    recordRoutedJump({
                      sessionId: res.sessionId,
                      workspaceId: res.workspaceId ?? null,
                      workspaceName: res.workspaceName ?? '',
                      isSandbox: false,
                      isAssistant: true,
                      mode: 'session',
                      matchReason: 'assistant',
                    });
                    navigateToSession(res.sessionId, {
                      workspaceId: res.workspaceId,
                      workspaceName: res.workspaceName,
                      title: res.title,
                    }, showMessage);
                  } else if (res?.mode === 'blank' && res.workspaceId) {
                    navigateToWorkspaceBlank(res.workspaceId, res.draftPrompt ?? '', showMessage, blankModelHintFromResult(res));
                  }
                } catch (e) {
                  showMessage(`${e.code ?? 'ASSISTANT_FAILED'}: ${e.message}`, 'error');
                } finally {
                  setDreamReviewPending(false);
                }
              };
              const dreamModelMode = maModel.mode || 'follow_assistant';
              return h('div', {
                key: 'asst-pro-box',
                className: 'fleet-routing-box',
                'data-testid': 'fleet-setting-assistant-proactivity',
                style: { marginTop: 12 },
              }, [
                h('div', { key: 'hd', className: 'fleet-between', style: { marginBottom: 8, gap: 8 } }, [
                  h('div', { key: 'l', className: 'fleet-row', style: { gap: 6 } }, [
                    h('span', { key: 'nm', style: { fontSize: 13, fontWeight: 600 } }, t('assistantProactivityLabel')),
                    h(Chip, { key: 'st', tone: proEnabled ? 'active' : 'neutral' }, proEnabled ? t('assistantProactivityBadgeOn') : t('assistantProactivityBadgeOff')),
                    h('button', {
                      key: 'help-btn',
                      type: 'button',
                      'data-testid': 'fleet-assistant-proactivity-help-btn',
                      'aria-label': t('assistantProactivityHelpLabel'),
                      'aria-expanded': proHelpOpen ? 'true' : 'false',
                      title: t('assistantProactivityHelpLabel'),
                      onClick: () => setProHelpOpen((v) => !v),
                      style: {
                        width: 18,
                        height: 18,
                        padding: 0,
                        borderRadius: '50%',
                        border: `1px solid ${proHelpOpen ? T.brand : T.border2}`,
                        background: proHelpOpen ? T.brandSoft : 'transparent',
                        color: proHelpOpen ? T.brand : T.label2,
                        fontSize: 11,
                        fontWeight: 700,
                        lineHeight: 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      },
                    }, '?'),
                  ]),
                  h(Switch, {
                    key: 'sw',
                    checked: proEnabled,
                    disabled: pending,
                    label: t('assistantProactivityLabel'),
                    onChange: (next) => patchMa((prev) => ({ ...prev, presetHint: null, enabled: next })),
                  }),
                ]),
                // 快捷预设行（始终可见，方便零 Token 党 / 均衡 / 多设备党一键切换）
                h('div', {
                  key: 'preset-row',
                  className: 'fleet-between',
                  'data-testid': 'fleet-mem-auto-presets',
                  style: { gap: 8, marginBottom: 8, flexWrap: 'wrap' },
                }, [
                  h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoPresetLabel')),
                  h('div', { key: 'seg', className: 'fleet-pill-group' }, [
                    ['saver', t('memAutoPresetSaver')],
                    ['balanced', t('memAutoPresetBalanced')],
                    ['multi_device', t('memAutoPresetMultiDevice')],
                  ].map(([pKey, label]) => h('button', {
                    key: pKey,
                    type: 'button',
                    className: 'fleet-pill',
                    'data-testid': `fleet-mem-auto-preset-${pKey}`,
                    style: { fontSize: 11.5, padding: '3px 8px' },
                    'data-active': ma.presetHint === pKey ? 'true' : 'false',
                    onClick: () => applyPreset(pKey),
                  }, label))),
                ]),
                proHelpOpen ? h('div', {
                  key: 'help-box',
                  'data-testid': 'fleet-assistant-proactivity-help-box',
                  style: {
                    marginBottom: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: T.bgLayer1,
                    border: `1px solid ${T.border2}`,
                    fontSize: 11.5,
                    lineHeight: 1.55,
                    color: T.label2,
                  },
                }, [
                  h('div', { key: 'h', style: { marginBottom: 4 } }, t('assistantProactivityHint')),
                  h('div', { key: 'cost' }, t('assistantProactivityCostHint')),
                ]) : null,
                proEnabled ? h('div', { key: 'body', style: { display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 8 } }, [
                  // A. 整理专用模型（统一选择器：跟随助理 / DSH 辅助模型 / 模型档案 / 任意具体模型）
                  h('div', {
                    key: 'model-sec',
                    'data-testid': 'fleet-mem-auto-model',
                    style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 8, background: T.bgLayer1, border: `1px solid ${T.border1}` },
                  }, [
                    h('span', { key: 'l', style: { fontSize: 12, fontWeight: 600 } }, t('memAutoModelLabel')),
                    h(UnifiedModelPickerTrigger, {
                      key: 'ump',
                      t,
                      catalog,
                      profiles,
                      strategies: [
                        { key: 'follow_assistant', icon: '🧭', label: t('memAutoModelFollow') },
                        { key: 'auxiliary', icon: '⚡', label: t('memAutoModelAuxiliary') },
                      ],
                      value: dreamModelMode === 'profile' && maModel.profileId
                        ? { kind: 'profile', profileId: maModel.profileId }
                        : (dreamModelMode === 'custom' && maModel.slot
                          ? { kind: 'model', slot: maModel.slot }
                          : { kind: 'strategy', key: dreamModelMode === 'auxiliary' ? 'auxiliary' : 'follow_assistant' }),
                      disabled: pending,
                      testid: 'fleet-mem-auto-model-picker',
                      pickerTitle: t('memAutoModelLabel'),
                      placeholder: t('memAutoModelFollow'),
                      onChange: (next) => {
                        if (!next || next.kind === 'strategy') {
                          updateDreamModel({
                            mode: next?.key === 'auxiliary' ? 'auxiliary' : 'follow_assistant',
                            profileId: null,
                            slot: null,
                          });
                        } else if (next.kind === 'profile') {
                          updateDreamModel({ mode: 'profile', profileId: next.profileId, slot: null });
                        } else if (next.kind === 'model') {
                          updateDreamModel({ mode: 'custom', profileId: null, slot: next.slot });
                        }
                      },
                    }),
                  ]),

                  // B. 触发时机（白天空闲 / 夜间深度整理 / 免打扰解耦）
                  h('div', {
                    key: 'sched-sec',
                    style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 8, background: T.bgLayer1, border: `1px solid ${T.border1}` },
                  }, [
                    h('div', { key: 'day-row', className: 'fleet-between', style: { gap: 8 } }, [
                      h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoDaytimeIdleLabel')),
                      h(Switch, {
                        key: 'sw',
                        checked: maSched.daytimeIdleEnabled !== false,
                        disabled: pending,
                        label: t('memAutoDaytimeIdleLabel'),
                        onChange: (next) => updateSched({ daytimeIdleEnabled: next }),
                      }),
                    ]),
                    maSched.daytimeIdleEnabled !== false ? h('div', { key: 'day-nums', className: 'fleet-row', style: { gap: 10, flexWrap: 'wrap' } }, [
                      h('label', { key: 'i', className: 'fleet-row', style: { gap: 4, fontSize: 11.5, color: T.label2 } }, [
                        t('memAutoIdleMinLabel'),
                        h('input', {
                          type: 'number',
                          min: 5,
                          max: 240,
                          className: 'fleet-input',
                          style: { width: 64, padding: '2px 6px', fontSize: 12 },
                          value: maSched.idleMinutes ?? 25,
                          onChange: (e) => updateSched({ idleMinutes: Number(e.target.value) || 25 }),
                        }),
                      ]),
                      h('label', { key: 'c', className: 'fleet-row', style: { gap: 4, fontSize: 11.5, color: T.label2 } }, [
                        t('memAutoCooldownMinLabel'),
                        h('input', {
                          type: 'number',
                          min: 15,
                          max: 1440,
                          className: 'fleet-input',
                          style: { width: 72, padding: '2px 6px', fontSize: 12 },
                          value: maSched.cooldownMinutes ?? 180,
                          onChange: (e) => updateSched({ cooldownMinutes: Number(e.target.value) || 180 }),
                        }),
                      ]),
                    ]) : null,
                    h('div', { key: 'night-row', className: 'fleet-between', style: { gap: 8, marginTop: 2 } }, [
                      h('span', { key: 'l', style: { fontSize: 12, fontWeight: 500 } }, t('memAutoNightlyLabel')),
                      h(Switch, {
                        key: 'sw',
                        checked: maSched.nightlyEnabled !== false,
                        disabled: pending,
                        label: t('memAutoNightlyLabel'),
                        onChange: (next) => updateSched({ nightlyEnabled: next }),
                      }),
                    ]),
                    maSched.nightlyEnabled !== false ? h('div', { key: 'night-cfg', style: { display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 6 } }, [
                      h('div', { key: 'mode-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
                        h('div', { key: 'seg', className: 'fleet-pill-group' }, [
                          ['scheduled', t('memAutoNightlyModeScheduled')],
                          ['quiet_idle', t('memAutoNightlyModeQuietIdle')],
                        ].map(([nKey, label]) => h('button', {
                          key: nKey,
                          type: 'button',
                          className: 'fleet-pill',
                          style: { fontSize: 11.5, padding: '2px 8px' },
                          'data-active': (maSched.nightlyTriggerMode || 'scheduled') === nKey ? 'true' : 'false',
                          onClick: () => updateSched({ nightlyTriggerMode: nKey }),
                        }, label))),
                        (maSched.nightlyTriggerMode || 'scheduled') === 'scheduled' ? h('label', { key: 'tm', className: 'fleet-row', style: { gap: 4, fontSize: 11.5, color: T.label2 } }, [
                          t('memAutoNightlyTimeLabel'),
                          h('input', {
                            type: 'time',
                            className: 'fleet-input',
                            style: { width: 96, padding: '2px 6px', fontSize: 12 },
                            value: maSched.nightlyTime || '02:00',
                            onChange: (e) => updateSched({ nightlyTime: e.target.value || '02:00' }),
                          }),
                        ]) : null,
                      ]),
                      h('div', { key: 'cu-row', className: 'fleet-between', style: { gap: 8 } }, [
                        h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 11.5 } }, t('memAutoCatchUpLabel')),
                        h(Switch, {
                          key: 'sw',
                          checked: maSched.catchUpOnWake !== false,
                          disabled: pending,
                          label: t('memAutoCatchUpLabel'),
                          onChange: (next) => updateSched({ catchUpOnWake: next }),
                        }),
                      ]),
                    ]) : null,
                    h('div', { key: 'qh-row', className: 'fleet-between', style: { gap: 8, marginTop: 2 } }, [
                      h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('assistantProactivityQuietHoursLabel')),
                      h('input', {
                        key: 'inp',
                        className: 'fleet-input',
                        style: { width: 150, padding: '4px 8px', fontSize: 12 },
                        value: maSched.quietHours ?? '23:00-08:00',
                        placeholder: t('assistantProactivityQuietHoursPlaceholder'),
                        onChange: (e) => updateSched({ quietHours: e.target.value }),
                      }),
                    ]),
                    h('div', { key: 'qh-note', className: 'fleet-muted', style: { fontSize: 11, lineHeight: 1.4 } }, t('memAutoQuietHoursHint')),
                  ]),

                  // C. 整理范围与能力开关
                  h('div', {
                    key: 'scope-sec',
                    style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 8, background: T.bgLayer1, border: `1px solid ${T.border1}` },
                  }, [
                    h('span', { key: 't', style: { fontSize: 12, fontWeight: 600 } }, t('memAutoScopesTitle')),
                    ...[
                      ['assistantMemory', t('memAutoScopeAssistant'), maScopes.assistantMemory !== false],
                      ['workspaceMemory', t('memAutoScopeWorkspaces'), maScopes.workspaceMemory !== false],
                      ['autoArchiveEpisodes', t('memAutoScopeEpisodes'), maScopes.autoArchiveEpisodes !== false],
                      ['allowDecisionsAppend', t('memAutoScopeDecisions'), maScopes.allowDecisionsAppend === true],
                      ['inboxPrep', t('memAutoScopeInboxPrep'), maScopes.inboxPrep !== false],
                      ['nudgeEnabled', t('assistantProactivityNudgeLabel'), maScopes.nudgeEnabled !== false],
                    ].map(([sKey, label, checked]) => h('div', { key: sKey, className: 'fleet-between', style: { gap: 8 } }, [
                      h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, label),
                      h(Switch, {
                        key: 'sw',
                        checked,
                        disabled: pending,
                        label,
                        onChange: (next) => updateScopes({ [sKey]: next }),
                      }),
                    ])),
                    h('div', { key: 'cad-row', className: 'fleet-between', style: { gap: 8 } }, [
                      h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('assistantProactivityCadenceLabel')),
                      h('div', { key: 'seg', className: 'fleet-pill-group' }, [
                        ['off', t('assistantProactivityCadenceOff')],
                        ['weekly', t('assistantProactivityCadenceWeekly')],
                        ['daily', t('assistantProactivityCadenceDaily')],
                      ].map(([cKey, label]) => h('button', {
                        key: cKey,
                        type: 'button',
                        className: 'fleet-pill',
                        style: { fontSize: 11.5, padding: '2px 8px' },
                        'data-active': proCadence === cKey ? 'true' : 'false',
                        onClick: () => updateScopes({ periodicReview: cKey }),
                      }, label))),
                    ]),
                  ]),

                  // D. Git 同步（AI 智能仓库同步开关 + 记忆默认同步）
                  h('div', {
                    key: 'git-sec',
                    'data-testid': 'fleet-mem-auto-gitsync',
                    style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 8, background: T.bgLayer1, border: `1px solid ${T.border1}` },
                  }, [
                    h('span', { key: 't', style: { fontSize: 12, fontWeight: 600 } }, t('memAutoGitTitle')),
                    h('div', {
                      key: 'smart-box',
                      style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', borderRadius: 6, background: T.bgLayer2, border: `1px solid ${T.border1}` },
                    }, [
                      h('div', { key: 'smart-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
                        h('span', { key: 'l', style: { fontSize: 12, fontWeight: 600, color: T.label } }, t('memAutoSmartSyncLabel')),
                        h('div', { key: 'r', className: 'fleet-row', style: { gap: 6 } }, [
                          h(Button, {
                            key: 'run',
                            small: true,
                            ghost: true,
                            pending: smartSyncRunning,
                            disabled: pending || smartSyncRunning,
                            testid: 'fleet-git-smart-sync-now-btn',
                            onClick: runSmartSyncNow,
                          }, smartSyncRunning ? t('memAutoSmartSyncRunning') : t('memAutoSmartSyncNowBtn')),
                          h(Switch, {
                            key: 'sw',
                            checked: maGit.smartRepoSyncEnabled === true,
                            disabled: pending,
                            testid: 'fleet-mem-git-smart-sync',
                            label: t('memAutoSmartSyncLabel'),
                            onChange: (next) => updateGit({ smartRepoSyncEnabled: next }),
                          }),
                        ]),
                      ]),
                      h('span', { key: 'hint', className: 'fleet-muted', style: { fontSize: 11.5, lineHeight: 1.45 } }, t('memAutoSmartSyncHint')),
                    ]),
                    h('div', { key: 'pm-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
                      h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoGitPersonalLabel')),
                      h('div', { key: 'seg', className: 'fleet-pill-group' }, [
                        ['off', t('memAutoGitModeOff')],
                        ['commit', t('memAutoGitModeCommit')],
                        ['sync', t('memAutoGitModeSync')],
                      ].map(([gKey, label]) => h('button', {
                        key: gKey,
                        type: 'button',
                        className: 'fleet-pill',
                        'data-testid': `fleet-mem-git-personal-${gKey}`,
                        style: { fontSize: 11.5, padding: '2px 8px' },
                        'data-active': (maGit.personalMemoryMode || 'commit') === gKey ? 'true' : 'false',
                        onClick: () => updateGit({ personalMemoryMode: gKey }),
                      }, label))),
                    ]),
                    h('div', { key: 'ws-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
                      h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoGitWorkspaceLabel')),
                      h('div', { key: 'seg', className: 'fleet-pill-group' }, [
                        ['off', t('memAutoGitModeOff')],
                        ['commit', t('memAutoGitModeCommit')],
                        ['sync', t('memAutoGitModeSync')],
                      ].map(([gKey, label]) => h('button', {
                        key: gKey,
                        type: 'button',
                        className: 'fleet-pill',
                        'data-testid': `fleet-mem-git-workspace-${gKey}`,
                        style: { fontSize: 11.5, padding: '2px 8px' },
                        'data-active': (maGit.workspaceDefaultMode || 'commit') === gKey ? 'true' : 'false',
                        onClick: () => updateGit({ workspaceDefaultMode: gKey }),
                      }, label))),
                    ]),
                    h('div', { key: 'ep-row', className: 'fleet-between', style: { gap: 8 } }, [
                      h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoGitExcludeEpisodes')),
                      h(Switch, {
                        key: 'sw',
                        checked: maGit.excludeEpisodesOnPush === true,
                        disabled: pending,
                        label: t('memAutoGitExcludeEpisodes'),
                        onChange: (next) => updateGit({ excludeEpisodesOnPush: next }),
                      }),
                    ]),
                  ]),

                  // E. Token 预算与高级选项（默认折叠，渐进展开）
                  h('div', { key: 'adv-wrap' }, [
                    h(Button, {
                      key: 'adv-toggle',
                      small: true,
                      ghost: true,
                      testid: 'fleet-mem-auto-advanced-toggle',
                      onClick: () => setDreamAdvancedOpen((v) => !v),
                    }, dreamAdvancedOpen ? t('memAutoAdvancedToggleHide') : t('memAutoAdvancedToggleShow')),
                    dreamAdvancedOpen ? h('div', {
                      key: 'adv-box',
                      style: { marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 8, background: T.bgLayer1, border: `1px solid ${T.border1}` },
                    }, [
                      h('div', { key: 'sd-row', className: 'fleet-between', style: { gap: 8 } }, [
                        h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoSkipNoDelta')),
                        h(Switch, {
                          key: 'sw',
                          checked: maBudget.skipIfNoDelta !== false,
                          disabled: pending,
                          label: t('memAutoSkipNoDelta'),
                          onChange: (next) => updateBudget({ skipIfNoDelta: next }),
                        }),
                      ]),
                      h('div', { key: 'nums', className: 'fleet-row', style: { gap: 10, flexWrap: 'wrap' } }, [
                        h('label', { key: 'mw', className: 'fleet-row', style: { gap: 4, fontSize: 11.5, color: T.label2 } }, [
                          t('memAutoMaxWorkspaces'),
                          h('input', {
                            type: 'number',
                            min: 1,
                            max: 20,
                            className: 'fleet-input',
                            style: { width: 58, padding: '2px 6px', fontSize: 12 },
                            value: maBudget.maxWorkspacesPerRun ?? 5,
                            onChange: (e) => updateBudget({ maxWorkspacesPerRun: Number(e.target.value) || 5 }),
                          }),
                        ]),
                        h('label', { key: 'ms', className: 'fleet-row', style: { gap: 4, fontSize: 11.5, color: T.label2 } }, [
                          t('memAutoMaxSessions'),
                          h('input', {
                            type: 'number',
                            min: 3,
                            max: 40,
                            className: 'fleet-input',
                            style: { width: 58, padding: '2px 6px', fontSize: 12 },
                            value: maBudget.maxSessionsPerRun ?? 15,
                            onChange: (e) => updateBudget({ maxSessionsPerRun: Number(e.target.value) || 15 }),
                          }),
                        ]),
                        h('label', { key: 'mt', className: 'fleet-row', style: { gap: 4, fontSize: 11.5, color: T.label2 } }, [
                          t('memAutoMinEpisodeTurns'),
                          h('input', {
                            type: 'number',
                            min: 2,
                            max: 20,
                            className: 'fleet-input',
                            style: { width: 58, padding: '2px 6px', fontSize: 12 },
                            value: maBudget.minSessionTurnsForEpisode ?? 3,
                            onChange: (e) => updateBudget({ minSessionTurnsForEpisode: Number(e.target.value) || 3 }),
                          }),
                        ]),
                      ]),
                      h('div', { key: 'dirty-row', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
                        h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoGitDirtyLabel')),
                        h('div', { key: 'seg', className: 'fleet-pill-group' }, [
                          ['commit_memory', t('memAutoGitDirtyCommitMemory')],
                          ['write_no_commit', t('memAutoGitDirtyWriteOnly')],
                          ['skip', t('memAutoGitDirtySkip')],
                        ].map(([dKey, label]) => h('button', {
                          key: dKey,
                          type: 'button',
                          className: 'fleet-pill',
                          style: { fontSize: 11.5, padding: '2px 8px' },
                          'data-active': (maGit.dirtyRepoPolicy || 'commit_memory') === dKey ? 'true' : 'false',
                          onClick: () => updateGit({ dirtyRepoPolicy: dKey }),
                        }, label))),
                      ]),
                      h('div', { key: 'pref-row', className: 'fleet-between', style: { gap: 8 } }, [
                        h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoCommitPrefix')),
                        h('input', {
                          key: 'inp',
                          className: 'fleet-input',
                          style: { width: 160, padding: '3px 8px', fontSize: 12 },
                          value: maGit.commitMessagePrefix || 'chore(memory):',
                          onChange: (e) => updateGit({ commitMessagePrefix: e.target.value }),
                        }),
                      ]),
                      h('div', { key: 'nov', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
                        h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('memAutoNightlyOverrideLabel')),
                        h(UnifiedModelPickerTrigger, {
                          key: 'ump',
                          t,
                          catalog,
                          profiles,
                          strategies: [
                            { key: 'same', icon: '↩️', label: t('memAutoNightlyOverrideClear') },
                            { key: 'auxiliary', icon: '⚡', label: t('memAutoModelAuxiliary') },
                          ],
                          value: maModel.nightlyOverride?.mode === 'profile' && maModel.nightlyOverride?.profileId
                            ? { kind: 'profile', profileId: maModel.nightlyOverride.profileId }
                            : (maModel.nightlyOverride?.mode === 'custom' && maModel.nightlyOverride?.slot
                              ? { kind: 'model', slot: maModel.nightlyOverride.slot }
                              : (maModel.nightlyOverride?.mode === 'auxiliary'
                                ? { kind: 'strategy', key: 'auxiliary' }
                                : { kind: 'strategy', key: 'same' })),
                          disabled: pending,
                          testid: 'fleet-mem-auto-nightly-model-picker',
                          pickerTitle: t('memAutoNightlyOverrideLabel'),
                          placeholder: t('memAutoNightlyOverrideClear'),
                          onChange: (next) => {
                            if (!next || (next.kind === 'strategy' && next.key === 'same')) {
                              updateDreamModel({ nightlyOverride: null });
                            } else if (next.kind === 'strategy' && next.key === 'auxiliary') {
                              updateDreamModel({ nightlyOverride: { mode: 'auxiliary', profileId: null, slot: null } });
                            } else if (next.kind === 'profile') {
                              updateDreamModel({ nightlyOverride: { mode: 'profile', profileId: next.profileId, slot: null } });
                            } else if (next.kind === 'model') {
                              updateDreamModel({ nightlyOverride: { mode: 'custom', profileId: null, slot: next.slot } });
                            }
                          },
                        }),
                      ]),
                    ]) : null,
                  ]),
                ]) : null,
                // F. ✨ 个人定制（查看标准整理规则 + 编辑记忆整理偏好 + 配置自定义后台任务）
                (() => {
                  const hasCustomMemory = Boolean(customMemoryDraft.trim());
                  const hasCustomTask = Boolean(customAgentTaskDraft.replace(/<!--[\s\S]*?-->/g, '').trim());
                  const customTaskSchedule = maCustomTask?.schedule || 'nightly_only';
                  const customTaskEffective = hasCustomTask && customTaskSchedule !== 'off';
                  return h('div', {
                    key: 'custom-sec',
                    'data-testid': 'fleet-dream-custom-section',
                    style: {
                      marginBottom: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: '9px 10px',
                      borderRadius: 8,
                      background: T.bgLayer1,
                      border: `1px solid ${T.border1}`,
                    },
                  }, [
                    h('div', { key: 'hd', className: 'fleet-between', style: { gap: 8 } }, [
                      h('span', { key: 't', style: { fontSize: 12, fontWeight: 600 } }, t('dreamCustomTitle')),
                      h(Button, {
                        key: 'std-btn',
                        small: true,
                        ghost: true,
                        disabled: pending,
                        testid: 'fleet-dream-view-standard-btn',
                        onClick: () => setStandardPromptModalOpen(true),
                      }, t('dreamCustomViewStandardBtn')),
                    ]),
                    // 编辑区 1：记忆整理偏好（dream-custom.md）
                    h('div', { key: 'mem-pref', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
                      h('button', {
                        key: 'tgl',
                        type: 'button',
                        className: 'fleet-custom-collapse-btn',
                        'data-testid': 'fleet-dream-custom-memory-toggle',
                        onClick: () => setCustomMemoryEditorOpen((v) => !v),
                      }, [
                        h('span', { key: 'l', className: 'fleet-row', style: { gap: 6 } }, [
                          h('span', { key: 'ar' }, customMemoryEditorOpen ? '▾' : '▸'),
                          h('span', { key: 'nm' }, t('dreamCustomMemoryTitle')),
                        ]),
                        h(Chip, { key: 'bg', tone: hasCustomMemory ? 'active' : 'neutral' },
                          hasCustomMemory ? t('dreamCustomActiveBadge') : t('dreamCustomEmptyBadge')),
                      ]),
                      customMemoryEditorOpen ? h('div', { key: 'ed', style: { display: 'flex', flexDirection: 'column', gap: 5, paddingLeft: 2 } }, [
                        h('div', { key: 'h', className: 'fleet-muted', style: { fontSize: 11.5, lineHeight: 1.45 } }, t('dreamCustomMemoryHint')),
                        h('textarea', {
                          key: 'ta',
                          className: 'fleet-textarea',
                          'data-testid': 'fleet-dream-custom-memory-input',
                          style: { minHeight: 84, fontSize: 12.5 },
                          maxLength: dreamPrompts?.maxCustomMemoryChars ?? 4000,
                          disabled: pending,
                          placeholder: t('dreamCustomMemoryPlaceholder'),
                          value: customMemoryDraft,
                          onChange: (e) => setCustomMemoryDraft(e.target.value),
                        }),
                        h('div', { key: 'cnt', className: 'fleet-muted', style: { fontSize: 11, textAlign: 'right' } },
                          `${customMemoryDraft.length} / ${dreamPrompts?.maxCustomMemoryChars ?? 4000}`),
                      ]) : null,
                    ]),
                    // 编辑区 2：自定义后台任务（dream-agent-task.md）
                    h('div', { key: 'agent-task', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
                      h('button', {
                        key: 'tgl',
                        type: 'button',
                        className: 'fleet-custom-collapse-btn',
                        'data-testid': 'fleet-dream-custom-task-toggle',
                        onClick: () => setCustomTaskEditorOpen((v) => !v),
                      }, [
                        h('span', { key: 'l', className: 'fleet-row', style: { gap: 6 } }, [
                          h('span', { key: 'ar' }, customTaskEditorOpen ? '▾' : '▸'),
                          h('span', { key: 'nm' }, t('dreamCustomAgentTitle')),
                        ]),
                        h(Chip, { key: 'bg', tone: customTaskEffective ? 'active' : 'neutral' },
                          customTaskEffective ? t('dreamCustomActiveBadge') : t('dreamCustomAgentEmptyBadge')),
                      ]),
                      customTaskEditorOpen ? h('div', { key: 'ed', style: { display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 2 } }, [
                        h('div', { key: 'h', className: 'fleet-muted', style: { fontSize: 11.5, lineHeight: 1.45 } }, t('dreamCustomAgentHint')),
                        h('div', { key: 'sched', className: 'fleet-between', style: { gap: 8, flexWrap: 'wrap' } }, [
                          h('span', { key: 'l', className: 'fleet-muted', style: { fontSize: 12 } }, t('dreamCustomAgentScheduleLabel')),
                          h('div', { key: 'seg', className: 'fleet-pill-group' }, [
                            ['off', t('dreamCustomAgentScheduleOff')],
                            ['nightly_only', t('dreamCustomAgentScheduleNightly')],
                            ['every_dream', t('dreamCustomAgentScheduleEvery')],
                          ].map(([sKey, label]) => h('button', {
                            key: sKey,
                            type: 'button',
                            className: 'fleet-pill',
                            'data-testid': `fleet-dream-custom-task-schedule-${sKey}`,
                            style: { fontSize: 11.5, padding: '2px 8px' },
                            'data-active': customTaskSchedule === sKey ? 'true' : 'false',
                            onClick: () => updateCustomTask({ schedule: sKey }),
                          }, label))),
                        ]),
                        h('textarea', {
                          key: 'ta',
                          className: 'fleet-textarea',
                          'data-testid': 'fleet-dream-custom-task-input',
                          style: { minHeight: 92, fontSize: 12.5 },
                          maxLength: dreamPrompts?.maxCustomAgentTaskChars ?? 8000,
                          disabled: pending,
                          placeholder: t('dreamCustomAgentPlaceholder'),
                          value: customAgentTaskDraft,
                          onChange: (e) => setCustomAgentTaskDraft(e.target.value),
                        }),
                        h('div', { key: 'cnt', className: 'fleet-muted', style: { fontSize: 11, textAlign: 'right' } },
                          `${customAgentTaskDraft.length} / ${dreamPrompts?.maxCustomAgentTaskChars ?? 8000}`),
                      ]) : null,
                    ]),
                  ]);
                })(),
                h('div', { key: 'ft', className: 'fleet-between', style: { gap: 8, paddingTop: 4, flexWrap: 'wrap' } }, [
                  h('span', { key: 'st', className: 'fleet-muted', style: { fontSize: 11.5 } }, statusLine),
                  h('div', { key: 'acts', className: 'fleet-row', style: { gap: 6 } }, [
                    h(Button, {
                      key: 'forget-btn',
                      small: true,
                      ghost: true,
                      disabled: pending,
                      testid: 'fleet-assistant-hard-forget-btn',
                      onClick: async () => {
                        setHardForgetOpen(true);
                        try {
                          const data = await api('assistant/memory/forgotten');
                          setForgottenData(data ?? { terms: [], sessionIds: [] });
                        } catch (e) {
                          setForgottenData({ terms: [], sessionIds: [] });
                          showMessage(`${e.code ?? 'LOAD_FAILED'}: ${e.message}`, 'error');
                        }
                      },
                    }, t('assistantHardForgetBtn')),
                    recentDreams.length > 0 ? h(Button, {
                      key: 'hist-btn',
                      small: true,
                      disabled: pending,
                      testid: 'fleet-assistant-dream-history-toggle',
                      onClick: () => setDreamHistoryOpen((v) => !v),
                    }, dreamHistoryOpen
                      ? t('assistantDreamHistoryHide')
                      : t('assistantDreamHistoryShow').replace('{n}', String(recentDreams.length))) : null,
                    h(Button, {
                      key: 'btn',
                      small: true,
                      pending: dreamRunning,
                      disabled: pending || dreamRunning,
                      testid: 'fleet-assistant-dream-now-btn',
                      onClick: runDreamNow,
                    }, dreamRunning ? t('assistantProactivityDreamRunning') : t('assistantProactivityDreamNowBtn')),
                  ]),
                ]),
                dreamHistoryOpen && selectedDream ? h('div', {
                  key: 'hist-box',
                  'data-testid': 'fleet-assistant-dream-history',
                  style: {
                    marginTop: 8,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: T.bgLayer1,
                    border: `1px solid ${T.border2}`,
                    fontSize: 12,
                    lineHeight: 1.55,
                    color: T.label,
                  },
                }, [
                  h('div', { key: 'tabs', className: 'fleet-row', style: { gap: 6, flexWrap: 'wrap', marginBottom: 8 } }, [
                    h('div', { key: 'pg', className: 'fleet-pill-group' }, recentDreams.map((rec, idx) => h('button', {
                      key: rec.id || idx,
                      type: 'button',
                      className: 'fleet-pill',
                      'data-testid': `fleet-assistant-dream-pill-${idx}`,
                      'data-active': safeHistoryIdx === idx ? 'true' : 'false',
                      style: { fontSize: 11, padding: '2px 8px' },
                      onClick: () => setDreamHistoryIdx(idx),
                    }, fmtDreamAt(rec.at)))),
                  ]),
                  h('div', { key: 'meta', className: 'fleet-muted', style: { fontSize: 11.5, marginBottom: 8 } }, [
                    t('assistantDreamHistorySources')
                      .replace('{sessions}', String(selectedDream.sessionCount || 0))
                      .replace('{memories}', String(selectedDream.memoryDocCount || 0)),
                    selectedDream.modelUsed ? ` · ${t('memAutoHistoryModelPrefix')}${selectedDream.modelUsed}` : '',
                    Array.isArray(selectedDream.workspaces) && selectedDream.workspaces.length > 0
                      ? `${t('assistantDreamHistoryWorkspaces')}${selectedDream.workspaces.join(' / ')}`
                      : '',
                  ].join('')),
                  Array.isArray(selectedDream.workspaceResults) && selectedDream.workspaceResults.length > 0 ? h('div', { key: 'ws-res', style: { marginBottom: 8 } }, [
                    h('div', { key: 't', style: { fontSize: 11.5, fontWeight: 600, color: T.label2, marginBottom: 4 } }, t('memAutoHistoryWorkspaces')),
                    h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, selectedDream.workspaceResults.map((wr, i) => {
                      const canUndo = Boolean(wr.commitHash || wr.backupId);
                      const rKey = `ws:${wr.workspaceId}:${wr.commitHash || wr.backupId || i}`;
                      const gitLabel = wr.gitStatus ? fmtGitSyncLabel(wr.gitStatus, wr.reason, wr.commitHash) : '';
                      return h('div', { key: rKey, className: 'fleet-between', style: { gap: 8, fontSize: 12 } }, [
                        h('span', { key: 's' }, [
                          `${wr.workspaceName || wr.workspaceId}：`,
                          wr.written?.length ? wr.written.join('、') : (gitLabel || wr.reason || wr.status),
                          wr.written?.length && gitLabel ? `（${gitLabel}）` : '',
                        ].join('')),
                        canUndo ? h(Button, {
                          key: 'rb',
                          small: true,
                          ghost: true,
                          pending: rollbackBusyKey === rKey,
                          disabled: Boolean(rollbackBusyKey),
                          onClick: () => rollbackConsolidation({
                            target: 'workspace',
                            workspaceId: wr.workspaceId,
                            commitHash: wr.commitHash || null,
                            backupId: wr.backupId || null,
                          }, rKey),
                        }, t('memAutoRollbackBtn')) : null,
                      ]);
                    })),
                  ]) : null,
                  selectedDream.personalGitSync && selectedDream.personalGitSync.status && selectedDream.personalGitSync.status !== 'non_git' ? h('div', {
                    key: 'pgit',
                    className: 'fleet-between',
                    style: { gap: 8, fontSize: 11.5, marginBottom: 8, color: T.label2 },
                  }, [
                    h('span', { key: 's' }, `${t('memAutoHistoryPersonalGit')}：${fmtGitSyncLabel(selectedDream.personalGitSync.status, selectedDream.personalGitSync.reason, selectedDream.personalGitSync.commitHash)}`),
                    selectedDream.personalGitSync.commitHash ? h(Button, {
                      key: 'rb',
                      small: true,
                      ghost: true,
                      pending: rollbackBusyKey === `personal:${selectedDream.personalGitSync.commitHash}`,
                      disabled: Boolean(rollbackBusyKey),
                      onClick: () => rollbackConsolidation({
                        target: 'personal',
                        commitHash: selectedDream.personalGitSync.commitHash,
                      }, `personal:${selectedDream.personalGitSync.commitHash}`),
                    }, t('memAutoRollbackBtn')) : null,
                  ]) : null,
                  selectedDream.smartRepoSync && selectedDream.smartRepoSync.dispatched ? h('div', {
                    key: 'sgit',
                    className: 'fleet-between',
                    style: { gap: 8, fontSize: 11.5, marginBottom: 8, color: T.label2 },
                  }, [
                    h('span', { key: 's' }, `${t('memAutoHistorySmartGit')}：${t('memAutoHistorySmartGitDesc').replace('{n}', String(selectedDream.smartRepoSync.repoCount || 0))}${selectedDream.smartRepoSync.repos?.length ? `（${selectedDream.smartRepoSync.repos.slice(0, 4).join('、')}）` : ''}`),
                    selectedDream.smartRepoSync.sessionId ? h(Button, {
                      key: 'open',
                      small: true,
                      ghost: true,
                      onClick: () => navigateToSession(selectedDream.smartRepoSync.sessionId, {
                        title: `🔄 Git 智能同步（${selectedDream.smartRepoSync.repoCount || 1}）`,
                      }, showMessage),
                    }, t('memAutoHistorySmartGitOpen')) : null,
                  ]) : null,
                  selectedDream.customAgentTask && (selectedDream.customAgentTask.dispatched || selectedDream.customAgentTask.error) ? h('div', {
                    key: 'ctask',
                    className: 'fleet-between',
                    style: { gap: 8, fontSize: 11.5, marginBottom: 8, color: selectedDream.customAgentTask.dispatched ? T.label2 : T.warnLabel },
                  }, [
                    h('span', { key: 's' }, selectedDream.customAgentTask.dispatched
                      ? `${t('dreamCustomHistoryTitle')}：${t('dreamCustomHistoryDesc')}`
                      : `${t('dreamCustomHistoryTitle')}：${t('dreamCustomHistoryFailedDesc').replace('{err}', selectedDream.customAgentTask.error || 'error')}`),
                    selectedDream.customAgentTask.dispatched && selectedDream.customAgentTask.sessionId ? h(Button, {
                      key: 'open',
                      small: true,
                      ghost: true,
                      testid: 'fleet-dream-history-custom-task-open',
                      onClick: () => navigateToSession(selectedDream.customAgentTask.sessionId, {
                        title: selectedDream.customAgentTask.title || t('dreamCustomHistoryTitle'),
                      }, showMessage),
                    }, t('dreamCustomHistoryOpen')) : null,
                  ]) : null,
                  (() => {
                    const sections = [
                      ['active', t('assistantDreamHistoryActive'), selectedDream.activeUpdates],
                      ['knowledge', t('assistantDreamHistoryKnowledge'), selectedDream.knowledgeUpdates],
                      ['evidence', t('assistantDreamHistoryEvidence'), selectedDream.evidenceNotes],
                      ['journal', t('assistantDreamHistoryJournal'), selectedDream.journalBullets],
                      ['inbox', t('assistantDreamHistoryInbox'), selectedDream.inboxItems],
                      ['stale', t('assistantDreamHistoryStale'), selectedDream.staleMemoryNotes],
                      ['blind', t('assistantDreamHistoryBlindspots'), selectedDream.blindspotNotes],
                    ].filter(([, , items]) => Array.isArray(items) && items.length > 0);
                    if (sections.length === 0 && !(selectedDream.workspaceResults?.length > 0) && !selectedDream.smartRepoSync?.dispatched && !selectedDream.customAgentTask?.dispatched) {
                      return h('div', { key: 'empty', className: 'fleet-muted', style: { fontSize: 11.5 } }, t('assistantDreamHistoryEmpty'));
                    }
                    return h('div', { key: 'secs', style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
                      ...sections.map(([sKey, title, items]) => h('div', { key: sKey }, [
                        h('div', { key: 't', style: { fontSize: 11.5, fontWeight: 600, color: T.label2, marginBottom: 2 } }, title),
                        h('ul', { key: 'ul', style: { margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 2 } }, items.map((line, i) => h('li', { key: i, style: { fontSize: 12, color: T.label } }, line))),
                      ])),
                      (() => {
                        const pendingDecisionCount = (selectedDream.staleMemoryNotes?.length || 0)
                          + (selectedDream.inboxItems?.length || 0)
                          + (selectedDream.blindspotNotes?.length || 0);
                        if (pendingDecisionCount === 0) return null;
                        return h('div', { key: 'rev-row', style: { display: 'flex', justifyContent: 'flex-end', paddingTop: 4 } }, [
                          h(Button, {
                            key: 'rev-btn',
                            small: true,
                            pending: dreamReviewPending,
                            disabled: pending || dreamReviewPending,
                            testid: 'fleet-assistant-dream-review-btn',
                            onClick: () => openDreamReviewDraft(selectedDream),
                          }, t('assistantDreamReviewBtnCount').replace('{n}', String(pendingDecisionCount))),
                        ]);
                      })(),
                    ]);
                  })(),
                ]) : null,
              ]);
            })(),

            // 2.7 Web 桌面通知、页内浮层提醒、轻提示音与可选 1 行 Webhook 锁屏推送
            (() => {
              const notifCfg = assistantDraft?.notifications ?? {
                browserEnabled: true,
                soundEnabled: true,
                dueReminders: true,
                delegationAlerts: true,
                sessionWaitingAlerts: true,
                sessionDoneAlerts: true,
                webhookUrl: '',
                webhookEvents: ['due', 'delegation', 'waiting'],
              };
              const updateNotif = (patch) => {
                setAssistantDraft((prev) => ({
                  ...prev,
                  notifications: {
                    browserEnabled: true,
                    soundEnabled: true,
                    dueReminders: true,
                    delegationAlerts: true,
                    sessionWaitingAlerts: true,
                    sessionDoneAlerts: true,
                    webhookUrl: '',
                    webhookEvents: ['due', 'delegation', 'waiting'],
                    ...(prev?.notifications ?? {}),
                    ...patch,
                  },
                }));
              };
              const toggleWebhookEvent = (evKey, checked) => {
                const cur = Array.isArray(notifCfg.webhookEvents) ? notifCfg.webhookEvents : ['due', 'delegation', 'waiting'];
                const next = checked ? [...new Set([...cur, evKey])] : cur.filter((x) => x !== evKey);
                updateNotif({ webhookEvents: next });
              };
              const requestBrowserPerm = async () => {
                const curPerm = getBrowserNotificationPermission();
                if (curPerm === 'insecure') {
                  setBrowserNotifPerm('insecure');
                  showMessage(t('notifPermInsecure'), 'warn');
                  return;
                }
                if (curPerm === 'unsupported') {
                  setBrowserNotifPerm('unsupported');
                  showMessage(t('notifPermUnsupported'), 'warn');
                  return;
                }
                try {
                  const res = await window.Notification.requestPermission();
                  setBrowserNotifPerm(res || getBrowserNotificationPermission());
                  if (res === 'granted') {
                    showMessage(t('notifPermGrantedToast'), 'ok');
                  } else {
                    showMessage(t('notifPermDeniedToast'), 'warn');
                  }
                } catch (e) {
                  showMessage(String(e?.message ?? e), 'error');
                }
              };
              const sendWebTest = async () => {
                if (testingWebNotif) return;
                setTestingWebNotif(true);
                try {
                  const prePerm = getBrowserNotificationPermission();
                  if (prePerm === 'default' && typeof window.Notification !== 'undefined') {
                    const perm = await window.Notification.requestPermission().catch(() => 'default');
                    setBrowserNotifPerm(perm);
                  }
                  const res = await api('assistant/notifications/test', { method: 'POST', body: { channel: 'web' } });
                  const permNow = getBrowserNotificationPermission();
                  setBrowserNotifPerm(permNow);
                  if (res?.notification) {
                    emitFloatingNotice(res.notification);
                    if (notifCfg.soundEnabled !== false) playNotificationChime();
                  }
                  if (permNow === 'granted' && res?.notification) {
                    try {
                      new window.Notification(res.notification.title, { body: res.notification.body, tag: res.notification.id });
                    } catch { /* ignore */ }
                    showMessage(t('notifTestWebOk'), 'ok');
                  } else if (permNow === 'insecure') {
                    showMessage(t('notifPermInsecure'), 'info');
                  } else if (permNow === 'denied') {
                    showMessage(t('notifPermDeniedToast'), 'warn');
                  } else {
                    showMessage(t('notifPermUnsupported'), 'info');
                  }
                } catch (e) {
                  showMessage(`${e.code ?? 'TEST_FAILED'}: ${e.message}`, 'error');
                } finally {
                  setTestingWebNotif(false);
                }
              };
              const sendWebhookTest = async () => {
                const url = String(notifCfg.webhookUrl ?? '').trim();
                if (!url) {
                  showMessage(t('notifWebhookEmptyWarn'), 'warn');
                  return;
                }
                if (testingWebhook) return;
                setTestingWebhook(true);
                try {
                  const res = await api('assistant/notifications/test', { method: 'POST', body: { channel: 'webhook', webhookUrl: url } });
                  if (res?.webhook?.sent) {
                    showMessage(t('notifWebhookTestOk').replace('{provider}', res.webhook.provider || 'webhook'), 'ok');
                  } else {
                    showMessage(t('notifWebhookTestFail').replace('{err}', res?.webhook?.error || res?.webhook?.reason || 'failed'), 'error');
                  }
                } catch (e) {
                  showMessage(`${e.code ?? 'WEBHOOK_FAILED'}: ${e.message}`, 'error');
                } finally {
                  setTestingWebhook(false);
                }
              };

              const permTone = browserNotifPerm === 'granted'
                ? 'active'
                : ((browserNotifPerm === 'denied' || browserNotifPerm === 'insecure') ? 'warn' : 'neutral');
              const permLabel = browserNotifPerm === 'granted'
                ? t('notifPermGranted')
                : (browserNotifPerm === 'insecure'
                  ? t('notifPermInsecureShort')
                  : (browserNotifPerm === 'denied'
                    ? t('notifPermDenied')
                    : (browserNotifPerm === 'unsupported' ? t('notifPermUnsupportedShort') : t('notifPermDefault'))));
              const webhookEventsList = Array.isArray(notifCfg.webhookEvents) ? notifCfg.webhookEvents : ['due', 'delegation', 'waiting'];

              return h('div', {
                key: 'notif-box',
                className: 'fleet-routing-box',
                'data-testid': 'fleet-setting-assistant-notifications',
                style: { marginTop: 12 },
              }, [
                h('div', { key: 'hd', className: 'fleet-between', style: { marginBottom: 6, gap: 8 } }, [
                  h('div', { key: 'l', className: 'fleet-row', style: { gap: 6 } }, [
                    h('span', { key: 'nm', style: { fontSize: 13, fontWeight: 600 } }, t('notifSectionTitle')),
                    h(Chip, { key: 'st', tone: permTone }, permLabel),
                  ]),
                  h(Switch, {
                    key: 'sw',
                    checked: notifCfg.browserEnabled !== false,
                    disabled: pending,
                    label: t('notifSectionTitle'),
                    testid: 'fleet-setting-browser-notif-enabled',
                    onChange: (checked) => updateNotif({ browserEnabled: checked }),
                  }),
                ]),
                h('div', { key: 'hint', className: 'fleet-muted', style: { fontSize: 11.5, lineHeight: 1.5, marginBottom: 8 } },
                  browserNotifPerm === 'insecure' ? t('notifPermInsecure') : t('notifSectionHint')),
                h('div', { key: 'actions', className: 'fleet-row', style: { gap: 8, marginBottom: 10, flexWrap: 'wrap' } }, [
                  browserNotifPerm === 'default' ? h(Button, {
                    key: 'req',
                    small: true,
                    primary: true,
                    disabled: pending,
                    testid: 'fleet-notif-request-perm-btn',
                    onClick: requestBrowserPerm,
                  }, t('notifRequestPermBtn')) : null,
                  h(Button, {
                    key: 'test',
                    small: true,
                    pending: testingWebNotif,
                    disabled: pending || testingWebNotif,
                    testid: 'fleet-notif-test-web-btn',
                    onClick: sendWebTest,
                  }, t('notifTestWebBtn')),
                  h(Button, {
                    key: 'wh-toggle',
                    small: true,
                    disabled: pending,
                    testid: 'fleet-notif-webhook-toggle',
                    onClick: () => setWebhookOpen((v) => !v),
                  }, webhookOpen || notifCfg.webhookUrl ? t('notifWebhookToggleHide') : t('notifWebhookToggleShow')),
                ]),
                h('div', { key: 'triggers', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: 6, marginBottom: (webhookOpen || notifCfg.webhookUrl) ? 10 : 0 } }, [
                  ['soundEnabled', t('notifTriggerSound')],
                  ['dueReminders', t('notifTriggerDue')],
                  ['delegationAlerts', t('notifTriggerDelegation')],
                  ['sessionWaitingAlerts', t('notifTriggerWaiting')],
                  ['sessionDoneAlerts', t('notifTriggerDone')],
                ].map(([field, label]) => h('label', {
                  key: field,
                  className: 'fleet-row',
                  style: { gap: 6, fontSize: 12, cursor: 'pointer', color: T.label },
                }, [
                  h('input', {
                    key: 'cb',
                    type: 'checkbox',
                    checked: notifCfg[field] !== false,
                    disabled: pending,
                    'data-testid': `fleet-notif-trigger-${field}`,
                    onChange: (e) => updateNotif({ [field]: e.target.checked }),
                  }),
                  h('span', { key: 'tx' }, label),
                ]))),
                (webhookOpen || Boolean(notifCfg.webhookUrl)) ? h('div', {
                  key: 'wh-box',
                  'data-testid': 'fleet-notif-webhook-box',
                  style: {
                    padding: '9px 10px',
                    borderRadius: 8,
                    background: T.bgLayer1,
                    border: `1px solid ${T.border2}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  },
                }, [
                  h('div', { key: 'wh-t', style: { fontSize: 12, fontWeight: 600, color: T.label } }, t('notifWebhookLabel')),
                  h('div', { key: 'wh-h', className: 'fleet-muted', style: { fontSize: 11.5, lineHeight: 1.45 } }, t('notifWebhookHint')),
                  h('div', { key: 'wh-row', className: 'fleet-row', style: { gap: 6 } }, [
                    h('input', {
                      key: 'inp',
                      type: 'url',
                      className: 'fleet-input',
                      'data-testid': 'fleet-notif-webhook-url',
                      value: notifCfg.webhookUrl || '',
                      placeholder: t('notifWebhookPlaceholder'),
                      disabled: pending,
                      style: { flex: 1, fontSize: 12, padding: '6px 9px' },
                      onChange: (e) => updateNotif({ webhookUrl: e.target.value }),
                    }),
                    h(Button, {
                      key: 'btn',
                      small: true,
                      pending: testingWebhook,
                      disabled: pending || testingWebhook || !String(notifCfg.webhookUrl ?? '').trim(),
                      testid: 'fleet-notif-test-webhook-btn',
                      onClick: sendWebhookTest,
                    }, t('notifWebhookTestBtn')),
                  ]),
                  h('div', { key: 'wh-ev', className: 'fleet-row', style: { gap: 10, flexWrap: 'wrap' } }, [
                    h('span', { key: 'lbl', className: 'fleet-muted', style: { fontSize: 11.5 } }, t('notifWebhookEventsLabel')),
                    ...[['due', t('notifEventDue')], ['delegation', t('notifEventDelegation')], ['waiting', t('notifEventWaiting')], ['done', t('notifEventDone')]].map(([evKey, evLabel]) => h('label', {
                      key: evKey,
                      className: 'fleet-row',
                      style: { gap: 4, fontSize: 11.5, cursor: 'pointer', color: T.label2 },
                    }, [
                      h('input', {
                        key: 'cb',
                        type: 'checkbox',
                        checked: webhookEventsList.includes(evKey),
                        disabled: pending,
                        onChange: (e) => toggleWebhookEvent(evKey, e.target.checked),
                      }),
                      h('span', { key: 'tx' }, evLabel),
                    ])),
                  ]),
                ]) : null,
              ]);
            })(),

            // 4. 模型档案画廊
            h('div', { key: 'prof-hd', className: 'fleet-between', style: { marginBottom: 10, paddingTop: 4 } }, [
              h('div', { key: 'l' }, [
                h('div', { key: 't', className: 'fleet-row', style: { gap: 8 } }, [
                  h('span', { key: 'nm', style: { fontSize: 14, fontWeight: 600 } }, t('profileGalleryTitle')),
                  h(Chip, { key: 'cnt', tone: activeProfiles.length > 0 ? 'info' : 'neutral' },
                    t('profileGalleryCount').replace('{active}', String(activeProfiles.length)).replace('{total}', String(profiles.length))),
                ]),
                h('div', { key: 'h', className: 'fleet-muted', style: { marginTop: 2 } }, t('routingTieringEnabledHint')),
              ]),
              h('div', { key: 'r', className: 'fleet-row', style: { gap: 10 } }, [
                h('div', { key: 'sw-wrap', className: 'fleet-row', style: { gap: 6 } }, [
                  h('span', { key: 'sl', className: 'fleet-muted', style: { fontSize: 12 } }, t('routingTieringShortLabel')),
                  h(Switch, {
                    key: 'sw',
                    checked: tieringOn,
                    disabled: pending,
                    testid: 'fleet-setting-tiering-enabled',
                    onChange: (checked) => setMrDraft((prev) => ({ ...prev, tieringEnabled: checked })),
                  }),
                ]),
                h(Button, {
                  key: 'add',
                  small: true,
                  primary: true,
                  disabled: pending || profiles.length >= 24,
                  testid: 'fleet-profile-add',
                  onClick: () => setEditingProfile({ mode: 'new' }),
                }, t('profileAddBtn')),
              ]),
            ]),

            profiles.length === 0
              ? h('div', { key: 'p-empty', className: 'fleet-empty', style: { marginBottom: 14 } }, t('profileGalleryEmpty'))
              : h('div', { key: 'p-grid', className: 'fleet-profile-grid', 'data-testid': 'fleet-profile-gallery' }, profiles.map((p) => {
                const boundSlot = p.provider && p.model
                  ? { provider: p.provider, model: p.model, ...(p.reasoningEffort ? { reasoningEffort: p.reasoningEffort } : {}) }
                  : null;
                const modelInfo = formatModelDisplay(boundSlot, catalog);
                const isDef = defMode === 'profile' && defaultModelCfg.profileId === p.id && Boolean(boundSlot);
                const isEmpty = !boundSlot;
                return h('div', {
                  key: p.id,
                  className: 'fleet-profile-card',
                  'data-default': isDef ? 'true' : 'false',
                  'data-empty': isEmpty ? 'true' : 'false',
                  'data-testid': `fleet-profile-card-${p.id}`,
                }, [
                  h('div', { key: 'top', className: 'fleet-between', style: { gap: 6 } }, [
                    h('div', { key: 'nm', className: 'fleet-row', style: { gap: 6, minWidth: 0, flexWrap: 'nowrap' } }, [
                      h('span', { key: 'ic', style: { fontSize: 16, lineHeight: 1 } }, p.icon || '✨'),
                      h('span', { key: 'tx', style: { fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.name || p.id),
                    ]),
                    isDef
                      ? h(Chip, { key: 'bg', tone: 'info' }, t('profileDefaultBadge'))
                      : (isEmpty
                        ? h(Chip, { key: 'bg', tone: 'neutral' }, t('profileUnboundTag'))
                        : h(Chip, { key: 'bg', tone: 'active' }, t('profileReadyBadge'))),
                  ]),

                  // 直点 2 秒换模型条
                  h('button', {
                    key: 'mbar',
                    type: 'button',
                    className: 'fleet-profile-model-bar',
                    'data-testid': `fleet-profile-quick-model-${p.id}`,
                    title: t('profileQuickSwapHint'),
                    disabled: pending,
                    onClick: () => setQuickPickProfile(p),
                  }, [
                    modelInfo
                      ? h('div', { key: 'v', className: 'fleet-row', style: { gap: 5, flex: 1, minWidth: 0, maxWidth: '100%', flexWrap: 'nowrap', overflow: 'hidden' } }, [
                        h('span', { key: 'pr', className: 'fleet-mp-provider-tag' }, modelInfo.provider),
                        h('span', { key: 'md', style: { fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, modelInfo.displayName),
                        modelInfo.effort ? h('span', { key: 'ef', className: 'fleet-mp-effort-pill' }, modelInfo.effort) : null,
                      ])
                      : h('span', { key: 'ph', className: 'fleet-muted', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('profileClickBindModel')),
                    h('span', { key: 'ed', className: 'fleet-muted', style: { fontSize: 11, flexShrink: 0 } }, '▾'),
                  ]),

                  h('div', { key: 'desc', className: 'fleet-profile-desc', title: p.whenToUse || '' },
                    p.whenToUse || t('profileNoDescHint')),

                  h('div', { key: 'ft', className: 'fleet-profile-foot' }, [
                    !isDef && boundSlot ? h(Button, {
                      key: 'mkdef',
                      small: true,
                      ghost: true,
                      disabled: pending,
                      testid: `fleet-profile-set-default-${p.id}`,
                      onClick: () => handleSetDefaultProfile(p.id),
                    }, t('profileSetDefaultBtn')) : h('span', { key: 'sp' }),
                    h('div', { key: 'acts', className: 'fleet-row', style: { gap: 4 } }, [
                      h(Button, {
                        key: 'edit',
                        small: true,
                        ghost: true,
                        disabled: pending,
                        testid: `fleet-profile-edit-${p.id}`,
                        onClick: () => setEditingProfile({ mode: 'edit', profile: p }),
                      }, t('profileEditBtn')),
                      profiles.length > 1 ? h(Button, {
                        key: 'del',
                        small: true,
                        ghost: true,
                        disabled: pending,
                        testid: `fleet-profile-delete-${p.id}`,
                        onClick: () => handleDeleteProfile(p.id),
                      }, t('deleteBtn')) : null,
                    ]),
                  ]),
                ]);
              })),

            // 5. 高级微调（折叠收起）
            h('div', { key: 'adv-wrap', style: { marginBottom: 12, paddingTop: 10, borderTop: `1px solid ${T.border1}` } }, [
              h('button', {
                key: 'adv-btn',
                type: 'button',
                className: 'fleet-btn fleet-btn-ghost fleet-btn-sm',
                'data-testid': 'fleet-routing-advanced-toggle',
                style: { paddingLeft: 2 },
                onClick: () => setAdvancedOpen((v) => !v),
              }, `${advancedOpen ? '▾' : '▸'} ${t('routingAdvancedToggle')}${advCount > 0 ? `（${t('routingAdvancedCount').replace('{count}', String(advCount))}）` : ''}`),

              advancedOpen ? h('div', { key: 'adv-body', 'data-testid': 'fleet-routing-advanced-body', style: { marginTop: 10 } }, [
                h('div', { key: 'min-chars-wrap', className: 'fleet-setting-row', style: { marginBottom: 10, paddingTop: 0 } }, [
                  h('div', { key: 'l' }, [
                    h('div', { key: 't', style: { fontSize: 13, fontWeight: 500 } }, t('routingMinCharsLabel')),
                    h('div', { key: 'h', className: 'fleet-muted' }, t('routingMinCharsHint')),
                  ]),
                  h('input', {
                    key: 'in',
                    type: 'number',
                    min: 2,
                    max: 40,
                    className: 'fleet-input',
                    'data-testid': 'fleet-setting-router-min-chars',
                    style: { width: 76, textAlign: 'center', minHeight: 32 },
                    value: String(mrDraft.minChars ?? 6),
                    onChange: (e) => {
                      const n = Number(e.target.value);
                      setMrDraft((prev) => ({
                        ...prev,
                        minChars: Number.isFinite(n) ? Math.max(2, Math.min(40, Math.round(n))) : 6,
                      }));
                    },
                  }),
                ]),
                h('div', { key: 'ws-hint', className: 'fleet-between', style: { gap: 8, marginBottom: 12, padding: '8px 10px', borderRadius: 8, background: T.bgPlatform, border: `1px solid ${T.border1}` } }, [
                  h('span', { key: 't', className: 'fleet-muted' }, t('routingWorkspacesManageHint')),
                  h(Button, { key: 'go', small: true, ghost: true, onClick: () => onNavigate?.('workspaces') }, t('routingGoWorkspacesBtn')),
                ]),
                h('div', { key: 'rules-wrap' }, [
                  h('label', { key: 'rl', style: { display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 2 } }, t('routingRulesLabel')),
                  h('div', { key: 'rh', className: 'fleet-muted', style: { marginBottom: 4 } }, t('routingRulesHint')),
                  h('textarea', {
                    key: 'rt',
                    className: 'fleet-textarea',
                    style: { minHeight: 72 },
                    'data-testid': 'fleet-setting-routing-rules',
                    placeholder: t('routingRulesPlaceholder'),
                    value: rulesDraft,
                    onChange: (e) => setRulesDraft(e.target.value),
                  }),
                ]),
              ]) : null,
            ]),

            // 6. 升级版一句话试跑
            h('div', { key: 'test-row', className: 'fleet-row', style: { gap: 8, marginBottom: testResult ? 10 : 12, alignItems: 'center' } }, [
              h('input', {
                key: 'tin',
                className: 'fleet-input',
                'data-testid': 'fleet-routing-test-input',
                style: { flex: 1, minHeight: 32 },
                placeholder: t('routingTestInputPlaceholder'),
                value: testInput,
                onChange: (e) => setTestInput(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Enter' && !testingRoute && routingStatus?.llmAvailable !== false) {
                    e.preventDefault();
                    runTestRouter();
                  }
                },
              }),
            ]),

            testResult ? h('div', {
              key: 'tres',
              'data-testid': 'fleet-routing-test-result',
              className: 'fleet-test-card',
            }, (() => {
              const r = testResult.result ?? {};
              const mInfo = formatModelDisplay(r.resolvedModel, catalog);
              return [
                h('div', { key: 'l1', className: 'fleet-between', style: { gap: 8 } }, [
                  h('div', { key: 'tags', className: 'fleet-row', style: { gap: 6 } }, [
                    h(Chip, { key: 'st', tone: testResult.ok ? 'active' : 'warn' }, testResult.ok ? t('routingTestPassBadge') : t('routingTestFailBadge')),
                    h(Chip, { key: 'ws', tone: 'neutral' }, `📁 ${r.workspaceName ?? r.workspaceId ?? t('headerAssistantLabel')}`),
                    r.profileName ? h(Chip, { key: 'pf', tone: 'info' }, `${r.profileIcon || '✨'} ${r.profileName}`) : null,
                    mInfo ? h(Chip, { key: 'md', tone: 'neutral' }, `${mInfo.provider}/${mInfo.displayName}${mInfo.effort ? ` (${mInfo.effort})` : ''}`) : null,
                  ]),
                  r.latencyMs != null ? h('span', { key: 'ms', className: 'fleet-muted', style: { fontSize: 11.5 } }, `${r.latencyMs}ms`) : null,
                ]),
                r.reason ? h('div', { key: 'rs', className: 'fleet-muted', style: { fontSize: 12 } }, `${t('routingTestReasonLabel')}: ${r.reason}`) : null,
                !testResult.ok ? h('div', { key: 'err', style: { color: T.warnLabel, fontSize: 12 } },
                  t('routingTestFail').replace('{err}', String(r.routerError ?? r.error ?? 'unavailable'))) : null,
                testResult.diagnosis ? h('div', { key: 'diag', style: { color: testResult.ok ? T.label2 : T.warnLabel, fontSize: 12 } }, testResult.diagnosis) : null,
              ];
            })()) : null,
          ];
        })()),

        h('div', { key: 'h-paths', className: 'fleet-between', style: { margin: '20px 0 10px' } }, [
          h('h2', { key: 't', className: 'fleet-h2', style: { margin: 0 } }, t('settingsPathsSection')),
          h('div', { key: 'btns', className: 'fleet-row' }, [
            router?.workspaceId ? h(Button, {
              key: 'chat', small: true, ghost: true,
              onClick: () => navigateToWorkspaceBlank(router.workspaceId, '', showMessage),
            }, t('openRouterSessionBtn')) : null,
            h(Button, { key: 'ed', small: true, onClick: () => setEditPathsOpen(true) }, t('settingsEditPaths')),
          ]),
        ]),
        h('div', { key: 'router', className: 'fleet-card', 'data-testid': 'fleet-router-info' }, [
          h('div', { key: 'grid', className: 'fleet-kv-grid' }, [
            h('div', { key: 'r1', className: 'fleet-kv-item' }, [
              h('div', { key: 'k1', className: 'fleet-kv-label' }, t('routerSessionLabel')),
              h('div', { key: 'v1', className: 'fleet-kv-val fleet-mono', 'data-testid': 'fleet-router-session' }, router?.controlRoot ?? settings?.controlRoot ?? '—'),
            ]),
            h('div', { key: 'r2', className: 'fleet-kv-item' }, [
              h('div', { key: 'k2', className: 'fleet-kv-label' }, t('routerSessionCount')),
              h('div', { key: 'v2', className: 'fleet-kv-val', 'data-testid': 'fleet-router-count' }, router == null ? '—' : String(router.sessionCount ?? 0)),
            ]),
            h('div', { key: 'r3', className: 'fleet-kv-item' }, [
              h('div', { key: 'k3', className: 'fleet-kv-label' }, t('initGlobalMemoryLabel')),
              h('div', { key: 'v3', className: 'fleet-kv-val fleet-mono' }, home?.globalMemoryRoot ?? '—'),
            ]),
            h('div', { key: 'r4', className: 'fleet-kv-item' }, [
              h('div', { key: 'k4', className: 'fleet-kv-label' }, t('assistantWorkspacePathLabel')),
              h('div', { key: 'v4', className: 'fleet-kv-val fleet-mono' }, home?.assistantWorkspacePath ?? '—'),
            ]),
            h('div', { key: 'r5', className: 'fleet-kv-item' }, [
              h('div', { key: 'k5', className: 'fleet-kv-label' }, t('agentsDocState')),
              h('div', { key: 'v5', className: 'fleet-kv-val', 'data-testid': 'fleet-agents-state' }, agentsStateText),
            ]),
          ]),
        ]),

        h('h2', { key: 'h-sec', className: 'fleet-h2' }, t('settingsSecuritySection')),
        h('div', { key: 'sec', className: 'fleet-card' }, [
          h('div', { key: 'sp-wrap', style: { marginBottom: 12 } }, [
            h('label', { key: 'sp-l', style: { display: 'block', fontSize: 13.5, fontWeight: 500, marginBottom: 2 } }, t('settingSensitivePaths')),
            h('div', { key: 'sp-h', className: 'fleet-muted', style: { marginBottom: 6 } }, t('settingSensitivePathsHint')),
            h('input', { key: 'sp', className: 'fleet-input fleet-mono', 'data-testid': 'fleet-setting-sensitive', value: sensitiveDraft, onChange: (e) => setSensitiveDraft(e.target.value) }),
          ]),
          h('div', { key: 'ig-wrap' }, [
            h('label', { key: 'ig-l', style: { display: 'block', fontSize: 13.5, fontWeight: 500, marginBottom: 2 } }, t('settingsIgnored')),
            h('div', { key: 'ig-h', className: 'fleet-muted', style: { marginBottom: 6 } }, t('settingsIgnoredHint')),
            h('input', { key: 'ig', className: 'fleet-input fleet-mono', 'data-testid': 'fleet-setting-ignored', value: ignoredDraft, onChange: (e) => setIgnoredDraft(e.target.value) }),
          ]),
        ]),

        settings?.pluginVersion ? h('div', {
          key: 'version-footer',
          'data-testid': 'fleet-setting-version',
          className: 'fleet-muted fleet-mono',
          style: {
            textAlign: 'center',
            fontSize: 11.5,
            padding: '10px 0 4px',
            opacity: 0.78,
          },
        }, `${t('settingsVersionLabel')} v${settings.pluginVersion}`) : null,

        anyDirty ? h('div', {
          key: 'sticky-save-bar',
          className: 'fleet-sticky-save-bar',
          'data-testid': 'fleet-settings-unsaved-bar',
        }, [
          h('div', { key: 'msg', className: 'fleet-row', style: { gap: 8 } }, [
            h('span', { key: 'dot', className: 'fleet-dot', style: { background: T.warn } }),
            h('span', { key: 'tx', style: { fontSize: 13, fontWeight: 600, color: T.label } }, t('settingsUnsavedNotice')),
          ]),
          h('div', { key: 'acts', className: 'fleet-row', style: { gap: 8 } }, [
            h(Button, {
              key: 'discard',
              small: true,
              ghost: true,
              disabled: pending,
              testid: 'fleet-settings-discard-btn',
              onClick: discardAllPending,
            }, t('settingsDiscardBtn')),
            h(Button, {
              key: 'save',
              small: true,
              primary: true,
              pending,
              disabled: pending,
              testid: 'fleet-settings-save-all-btn',
              onClick: saveAllPending,
            }, t('settingsSaveAllBtn')),
          ]),
        ]) : null,

        standardPromptModalOpen ? h(ModalDialog, {
          key: 'std-prompt-modal',
          title: t('dreamCustomStandardModalTitle'),
          testid: 'fleet-dream-standard-prompt-modal',
          onClose: () => setStandardPromptModalOpen(false),
          footer: h(Button, {
            key: 'close',
            ghost: true,
            onClick: () => setStandardPromptModalOpen(false),
          }, t('dismiss')),
        }, [
          h('div', { key: 'hint', className: 'fleet-muted', style: { fontSize: 12, lineHeight: 1.55, marginBottom: 10 } }, t('dreamCustomStandardModalHint')),
          h('pre', {
            key: 'body',
            className: 'fleet-pre fleet-mono',
            'data-testid': 'fleet-dream-standard-prompt-text',
            style: {
              padding: '10px 12px',
              borderRadius: 8,
              background: T.bgBase,
              border: `1px solid ${T.border1}`,
              maxHeight: '52vh',
              overflowY: 'auto',
              fontSize: 12,
              lineHeight: 1.55,
            },
          }, dreamPrompts?.standardSystemPrompt || '—'),
        ]) : null,

        editPathsOpen ? h(EditPathsModal, {
          key: 'ep-modal', t, home, onClose: () => setEditPathsOpen(false),
          onSaved: async () => { setEditPathsOpen(false); await load(); onChanged?.(); },
          showMessage,
        }) : null,

        editingProfile ? h(ProfileEditorModal, {
          key: 'prof-modal',
          t,
          catalog,
          profile: editingProfile.mode === 'edit' ? editingProfile.profile : null,
          existingIds: new Set(profiles.map((p) => p.id)),
          isDefault: Boolean(
            editingProfile.mode === 'edit'
            && defaultModelCfg?.mode === 'profile'
            && defaultModelCfg.profileId === editingProfile.profile?.id,
          ),
          onClose: () => setEditingProfile(null),
          onSave: handleSaveProfile,
        }) : null,

        quickPickProfile ? h(ModelPickerModal, {
          key: 'qpick-modal',
          t,
          title: t('profileQuickSwapTitle').replace('{name}', quickPickProfile.name || quickPickProfile.id),
          catalog,
          value: quickPickProfile.provider && quickPickProfile.model
            ? {
              provider: quickPickProfile.provider,
              model: quickPickProfile.model,
              ...(quickPickProfile.reasoningEffort ? { reasoningEffort: quickPickProfile.reasoningEffort } : {}),
            }
            : null,
          allowClear: true,
          clearLabel: t('profileModelUnbindBtn'),
          onClose: () => setQuickPickProfile(null),
          onSelect: (slot) => handleQuickModelSwap(quickPickProfile, slot),
        }) : null,

        hardForgetOpen ? h(ModalDialog, {
          key: 'hard-forget-modal',
          title: t('assistantHardForgetTitle'),
          testid: 'fleet-hard-forget-modal',
          pending: forgetBusy,
          onClose: () => { if (!forgetBusy) setHardForgetOpen(false); },
          footer: h(Button, {
            key: 'close',
            ghost: true,
            disabled: forgetBusy,
            onClick: () => setHardForgetOpen(false),
          }, t('dismiss')),
        }, (() => {
          const terms = Array.isArray(forgottenData?.terms) ? forgottenData.terms : [];
          const sessions = Array.isArray(forgottenData?.sessionIds) ? forgottenData.sessionIds : [];
          const runHardForget = async () => {
            const q = forgetQuery.trim();
            if (q.length < 2) {
              showMessage(t('assistantHardForgetEmptyWarn'), 'info');
              return;
            }
            setForgetBusy(true);
            try {
              const res = await api('assistant/memory/forget', {
                method: 'POST',
                body: { query: q, blockRecall: true, userConfirmed: true },
              });
              setForgetQuery('');
              showMessage(
                t('assistantHardForgetDoneToast')
                  .replace('{query}', q)
                  .replace('{count}', String(res?.removedLines ?? 0))
                  .replace('{files}', String(res?.deletedFiles?.length ?? 0)),
                'ok',
              );
              const refreshed = await api('assistant/memory/forgotten').catch(() => null);
              if (refreshed) setForgottenData(refreshed);
            } catch (e) {
              showMessage(`${e.code ?? 'FORGET_FAILED'}: ${e.message}`, 'error');
            } finally {
              setForgetBusy(false);
            }
          };
          const handleUnforget = async (id, kind) => {
            setForgetBusy(true);
            try {
              const res = await api('assistant/memory/unforget', {
                method: 'POST',
                body: { id, kind, userConfirmed: true },
              });
              setForgottenData({
                terms: Array.isArray(res?.terms) ? res.terms : [],
                sessionIds: Array.isArray(res?.sessionIds) ? res.sessionIds : [],
              });
              showMessage(t('assistantHardForgetUnforgotToast'), 'ok');
            } catch (e) {
              showMessage(`${e.code ?? 'UNFORGET_FAILED'}: ${e.message}`, 'error');
            } finally {
              setForgetBusy(false);
            }
          };
          return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
            h('div', { key: 'hint', className: 'fleet-muted', style: { fontSize: 12, lineHeight: 1.55 } }, t('assistantHardForgetHint')),
            h('div', { key: 'inp-row', className: 'fleet-row', style: { gap: 8 } }, [
              h('input', {
                key: 'q',
                className: 'fleet-input',
                'data-testid': 'fleet-hard-forget-input',
                style: { flex: 1, minHeight: 34 },
                placeholder: t('assistantHardForgetPlaceholder'),
                value: forgetQuery,
                disabled: forgetBusy,
                onChange: (e) => setForgetQuery(e.target.value),
                onKeyDown: (e) => { if (e.key === 'Enter' && !forgetBusy) runHardForget(); },
              }),
              h(Button, {
                key: 'go',
                danger: true,
                small: true,
                pending: forgetBusy,
                disabled: forgetBusy,
                testid: 'fleet-hard-forget-submit',
                onClick: runHardForget,
              }, t('assistantHardForgetRunBtn')),
            ]),
            h('div', { key: 'list-hd', style: { fontSize: 12.5, fontWeight: 600, marginTop: 4 } },
              `${t('assistantHardForgetListTitle')} (${terms.length + sessions.length})`),
            terms.length === 0 && sessions.length === 0
              ? h('div', { key: 'empty', className: 'fleet-muted', style: { fontSize: 12 } }, t('assistantHardForgetListEmpty'))
              : h('div', { key: 'items', style: { display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 240, overflowY: 'auto' } }, [
                ...terms.map((item) => h('div', {
                  key: item.id,
                  className: 'fleet-between',
                  'data-testid': 'fleet-forgotten-term-row',
                  style: {
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: T.bgLayer1,
                    border: `1px solid ${T.border1}`,
                    gap: 8,
                  },
                }, [
                  h('span', { key: 'tx', style: { fontSize: 12.5, wordBreak: 'break-all' } }, item.term),
                  h(Button, {
                    key: 'rm',
                    small: true,
                    ghost: true,
                    disabled: forgetBusy,
                    testid: `fleet-unforget-term-${item.id}`,
                    onClick: () => handleUnforget(item.id, 'term'),
                  }, t('assistantHardForgetUnforgetBtn')),
                ])),
                ...sessions.map((item) => h('div', {
                  key: item.id,
                  className: 'fleet-between',
                  'data-testid': 'fleet-forgotten-session-row',
                  style: {
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: T.bgLayer1,
                    border: `1px solid ${T.border1}`,
                    gap: 8,
                  },
                }, [
                  h('div', { key: 'tx', className: 'fleet-row', style: { gap: 6 } }, [
                    h(Chip, { key: 'tag', tone: 'neutral' }, t('assistantHardForgetSessionTag')),
                    h('span', { key: 'sid', className: 'fleet-mono', style: { fontSize: 12 } }, item.sessionId),
                  ]),
                  h(Button, {
                    key: 'rm',
                    small: true,
                    ghost: true,
                    disabled: forgetBusy,
                    testid: `fleet-unforget-session-${item.id}`,
                    onClick: () => handleUnforget(item.id, 'session'),
                  }, t('assistantHardForgetUnforgetBtn')),
                ])),
              ]),
          ]);
        })()) : null,
      ]);
    }

    // ---- 1. 顶部万向发射台（OmniLauncher，含打字实时路由预览 + 可选模型档位切换）----
    function formatShortModelName(slot) {
      if (!slot?.model) return '';
      const tail = String(slot.model).split('/').pop() || String(slot.model);
      return tail.length > 22 ? `${tail.slice(0, 20)}…` : tail;
    }

    function OmniLauncher({ t, projects, bots, experts, modelRouting, modelCatalog, assistant, assistantWorkspaceId, assistantLatestSessionId, assistantColdStart, showMessage, onLaunched }) {
      const [selectedTarget, setSelectedTarget] = React.useState('smart'); // 'smart' | 'assistant' | 'sandbox' | workspaceId
      const [attachedBotId, setAttachedBotId] = React.useState('');
      const [text, setText] = React.useState('');
      const [pending, setPending] = React.useState(false);
      const [candidates, setCandidates] = React.useState(null);
      const [llmPreview, setLlmPreview] = React.useState(null); // { text, data }
      const [lockedModelPreview, setLockedModelPreview] = React.useState(null); // { target, text, data }
      const [previewLoading, setPreviewLoading] = React.useState(false);
      // null (auto) | { kind: 'profile', profileId } | { kind: 'model', model: Slot }
      const [modelOverride, setModelOverride] = React.useState(null);
      const [modelPopoverOpen, setModelPopoverOpen] = React.useState(false);
      const [customModelPickerOpen, setCustomModelPickerOpen] = React.useState(false);
      const popoverWrapRef = React.useRef(null);

      const latestTextRef = React.useRef('');
      latestTextRef.current = text.trim();
      const previewPromiseRef = React.useRef(null); // { text, promise }
      const lockedPreviewPromiseRef = React.useRef(null); // { target, text, promise }
      const lastLlmSuggestionRef = React.useRef(null); // { text, workspaceId, tier, profileId }
      const llmPreviewRef = React.useRef(null);
      llmPreviewRef.current = llmPreview;
      const launchInFlightRef = React.useRef(false); // launch() 重入守卫

      React.useEffect(() => {
        if (!modelPopoverOpen) return undefined;
        const onDocClick = (ev) => {
          if (popoverWrapRef.current && !popoverWrapRef.current.contains(ev.target)) {
            setModelPopoverOpen(false);
          }
        };
        const onKey = (ev) => {
          if (ev.key === 'Escape') setModelPopoverOpen(false);
        };
        document.addEventListener('mousedown', onDocClick);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDocClick);
          document.removeEventListener('keydown', onKey);
        };
      }, [modelPopoverOpen]);

      const quickWorkspaces = React.useMemo(() => (projects ?? [])
        .slice()
        .sort((a, b) => {
          const rDiff = (b.runningCount > 0 ? 1 : 0) - (a.runningCount > 0 ? 1 : 0);
          if (rDiff !== 0) return rDiff;
          const aDiff = Number(b.lastActivityMs ?? 0) - Number(a.lastActivityMs ?? 0);
          if (aDiff !== 0) return aDiff;
          if (Boolean(b.adopted) !== Boolean(a.adopted)) return b.adopted ? 1 : -1;
          return String(a.title || a.id).localeCompare(String(b.title || b.id));
        })
        .slice(0, 10), [projects]);

      const namePreview = React.useMemo(
        () => (selectedTarget === 'smart' ? previewSmartRoute(text, projects) : null),
        [selectedTarget, text, projects],
      );

      const cleanText = text.trim();
      const routerEnabled = modelRouting?.routerEnabled !== false;
      const minChars = Number.isFinite(Number(modelRouting?.minChars))
        ? Math.max(2, Math.min(40, Math.round(Number(modelRouting.minChars))))
        : 6;
      const isPureNameShortcut = Boolean(
        selectedTarget === 'smart' && namePreview?.kind === 'workspace' && namePreview?.isPureNav,
      );

      const allProfiles = Array.isArray(modelRouting?.profiles) ? modelRouting.profiles : [];
      const activeProfiles = React.useMemo(
        () => allProfiles.filter((p) => p && p.enabled !== false && p.provider && p.model),
        [allProfiles],
      );
      const tieringActive = Boolean(modelRouting?.tieringEnabled && activeProfiles.length > 0);

      React.useEffect(() => {
        if (selectedTarget !== 'smart' || !cleanText || isPureNameShortcut || !routerEnabled || cleanText.length < minChars) {
          setPreviewLoading(false);
          // 关闭路由 / 抬高 minChars / 命中名称直达时，旧 LLM 建议一律作废，
          // 防止 activeLlm 用陈旧预览绕开服务端 source:'disabled' 路径。
          if (!cleanText || !routerEnabled || cleanText.length < minChars || isPureNameShortcut) {
            setLlmPreview(null);
            lastLlmSuggestionRef.current = null;
            previewPromiseRef.current = null;
          }
          return undefined;
        }
        const prev = llmPreviewRef.current;
        const prevData = prev?.data;
        if (
          prev
          && prevData?.source === 'llm'
          && prevData?.kind === 'workspace'
          && Number(prevData?.confidence ?? 0) >= 0.75
          && cleanText.startsWith(prev.text)
          && (cleanText.length - prev.text.length) < 10
        ) {
          setPreviewLoading(false);
          return undefined;
        }

        const ac = new AbortController();
        const timer = setTimeout(() => {
          setPreviewLoading(true);
          const p = api('route-preview', {
            method: 'POST',
            body: { text: cleanText },
            signal: ac.signal,
          }).then((data) => {
            if (latestTextRef.current === cleanText) {
              setLlmPreview({ text: cleanText, data });
              if (data?.source === 'llm') {
                lastLlmSuggestionRef.current = {
                  text: cleanText,
                  workspaceId: data.workspaceId ?? 'assistant',
                  tier: data.tier ?? null,
                  profileId: data.profileId ?? null,
                };
              }
              setPreviewLoading(false);
            }
            return data;
          }).catch((e) => {
            if (!ac.signal.aborted && latestTextRef.current === cleanText) {
              setLlmPreview({
                text: cleanText,
                data: {
                  kind: 'assistant',
                  workspaceId: 'assistant',
                  workspaceName: t('headerAssistantLabel'),
                  source: 'fallback',
                  routerDegraded: true,
                  routerError: e.message,
                },
              });
              setPreviewLoading(false);
            }
            return null;
          });
          previewPromiseRef.current = { text: cleanText, promise: p };
        }, 750);
        return () => {
          clearTimeout(timer);
          ac.abort();
        };
      }, [selectedTarget, cleanText, isPureNameShortcut, routerEnabled, minChars]);

      // 工作区或个人助理已锁定时：解耦工作区识别，自动运行纯模型档案预热
      const lockedWorkspace = selectedTarget !== 'smart' && selectedTarget !== 'sandbox' && selectedTarget !== 'assistant'
        ? (projects ?? []).find((p) => p.id === selectedTarget) ?? null
        : null;
      const assistantLockedMode = (assistant?.model?.mode || 'auto') !== 'auto';
      const lockedHasFixedModel = selectedTarget === 'assistant'
        ? assistantLockedMode
        : Boolean(
          lockedWorkspace
          && (modelRouting?.workspaceModels?.[lockedWorkspace.id]?.mode === 'model'
            || (tieringActive && modelRouting?.workspaceModels?.[lockedWorkspace.id]?.mode === 'profile')),
        );

      React.useEffect(() => {
        if (
          selectedTarget === 'smart'
          || !cleanText
          || !routerEnabled
          || !tieringActive
          || cleanText.length < minChars
          || modelOverride !== null
          || lockedHasFixedModel
          || activeProfiles.length < 2
        ) {
          setPreviewLoading(false);
          if (selectedTarget === 'smart' || !cleanText || !routerEnabled || !tieringActive || cleanText.length < minChars) {
            setLockedModelPreview(null);
            lockedPreviewPromiseRef.current = null;
          }
          return undefined;
        }
        const ac = new AbortController();
        const timer = setTimeout(() => {
          setPreviewLoading(true);
          const body = selectedTarget === 'assistant' || selectedTarget === 'sandbox'
            ? { text: cleanText, lockedAssistant: true }
            : { text: cleanText, lockedWorkspaceId: selectedTarget };
          const p = api('route-preview', {
            method: 'POST',
            body,
            signal: ac.signal,
          }).then((data) => {
            if (latestTextRef.current === cleanText) {
              setLockedModelPreview({ target: selectedTarget, text: cleanText, data });
              if (data?.source === 'llm') {
                lastLlmSuggestionRef.current = {
                  text: cleanText,
                  workspaceId: selectedTarget === 'sandbox' ? 'assistant' : selectedTarget,
                  tier: data.tier ?? null,
                  profileId: data.profileId ?? null,
                };
              }
              setPreviewLoading(false);
            }
            return data;
          }).catch(() => {
            if (!ac.signal.aborted && latestTextRef.current === cleanText) {
              setPreviewLoading(false);
            }
            return null;
          });
          lockedPreviewPromiseRef.current = { target: selectedTarget, text: cleanText, promise: p };
        }, 750);
        return () => {
          clearTimeout(timer);
          ac.abort();
        };
      }, [selectedTarget, cleanText, routerEnabled, tieringActive, minChars, modelOverride, lockedHasFixedModel, activeProfiles.length]);

      const activeLlm = (() => {
        if (selectedTarget !== 'smart' || !llmPreview) return null;
        // 配置门槛：路由被关闭或文本低于 minChars 时旧预览不得再被采用。
        if (!routerEnabled || cleanText.length < minChars) return null;
        if (llmPreview.text === cleanText) return llmPreview.data;
        const d = llmPreview.data;
        if (
          d?.source === 'llm'
          && d?.kind === 'workspace'
          && Number(d?.confidence ?? 0) >= 0.75
          && cleanText.startsWith(llmPreview.text)
          && (cleanText.length - llmPreview.text.length) < 10
        ) {
          return d;
        }
        return null;
      })();

      const activeLockedModelLlm = (() => {
        if (selectedTarget === 'smart' || !lockedModelPreview) return null;
        if (!routerEnabled || !tieringActive || cleanText.length < minChars) return null;
        if (modelOverride !== null || lockedHasFixedModel) return null;
        if (lockedModelPreview.target !== selectedTarget) return null;
        if (lockedModelPreview.text === cleanText) return lockedModelPreview.data;
        return null;
      })();

      const effectiveRoute = React.useMemo(() => {
        if (selectedTarget !== 'smart') return null;
        if (isPureNameShortcut) return namePreview;
        if (activeLlm) return activeLlm;
        if (namePreview && namePreview.kind !== 'none') return namePreview;
        return null;
      }, [selectedTarget, isPureNameShortcut, activeLlm, namePreview]);

      // 计算发射台「明牌将用模型」展示信息（严格对齐后端四级优先级链）
      const displayedModelInfo = React.useMemo(() => {
        const profileById = new Map(allProfiles.map((p) => [p.id, p]));
        const slotOfP = (p) => (p?.provider && p?.model
          ? { provider: p.provider, model: p.model, ...(p.reasoningEffort ? { reasoningEffort: p.reasoningEffort } : {}) }
          : null);

        // 1. 发射台临时手选具体模型
        if (modelOverride?.kind === 'model' && modelOverride.model?.provider && modelOverride.model?.model) {
          return {
            source: 'explicit-model',
            badge: '🎯',
            profileName: null,
            slot: modelOverride.model,
          };
        }
        // 2. 发射台手动选档案
        if (modelOverride?.kind === 'profile' && modelOverride.profileId) {
          const p = profileById.get(modelOverride.profileId);
          const slot = slotOfP(p);
          if (slot) {
            return {
              source: 'explicit-profile',
              badge: p.icon || '🎯',
              profileName: p.name,
              profileId: p.id,
              slot,
            };
          }
        }

        // 2c. 个人助理手动锁定模型（mode === 'auto' 时放开给智能路由选档案）
        const isAssistantTarget = selectedTarget === 'assistant'
          || selectedTarget === 'sandbox'
          || (selectedTarget === 'smart' && (effectiveRoute?.kind === 'assistant' || effectiveRoute?.kind === 'sandbox'));
        const asstCfg = assistant?.model ?? { mode: 'auto' };
        if (isAssistantTarget && asstCfg.mode && asstCfg.mode !== 'auto') {
          if (asstCfg.mode === 'model' && asstCfg.model?.provider && asstCfg.model?.model) {
            return {
              source: 'assistant-model',
              badge: '🧭',
              profileName: t('launcherModelAssistantAuto'),
              slot: asstCfg.model,
            };
          }
          if (asstCfg.mode === 'profile' && asstCfg.profileId) {
            const p = profileById.get(asstCfg.profileId);
            const slot = slotOfP(p);
            if (slot) {
              return {
                source: 'assistant-profile',
                badge: '🧭',
                profileName: p.name,
                profileId: p.id,
                slot,
              };
            }
          }
          if (asstCfg.mode === 'dsh') {
            return {
              source: 'dsh-default',
              badge: '○',
              profileName: t('launcherModelDshDefault'),
              slot: modelCatalog?.default ?? null,
            };
          }
        }

        // 确定当前目标工作区 ID（用于检测工作区固定模型）
        const previewWsId = selectedTarget !== 'smart'
          ? (selectedTarget === 'sandbox' || selectedTarget === 'assistant' ? null : selectedTarget)
          : (effectiveRoute?.kind === 'workspace' ? (effectiveRoute.workspaceId ?? effectiveRoute.workspace?.id ?? null) : null);

        // 3. 工作区固定策略
        if (previewWsId) {
          const wm = modelRouting?.workspaceModels?.[previewWsId];
          if (wm?.mode === 'model' && wm.model?.provider && wm.model?.model) {
            return {
              source: 'workspace-model',
              badge: '📁',
              profileName: t('launcherModelWsFixed'),
              slot: wm.model,
            };
          }
          if (wm?.mode === 'profile' && wm.profileId && tieringActive) {
            const p = profileById.get(wm.profileId);
            const slot = slotOfP(p);
            if (slot) {
              return {
                source: 'workspace-profile',
                badge: p.icon || '📁',
                profileName: p.name,
                profileId: p.id,
                slot,
              };
            }
          }
        }

        // 4. 智能路由命中档案（完整路由或纯模型路由；mode==='auto' 的个人助理同样走这里）
        const llmData = selectedTarget === 'smart' ? activeLlm : activeLockedModelLlm;
        if (tieringActive && llmData?.profileId && (!llmData.modelSource || llmData.modelSource === 'router-profile')) {
          const p = profileById.get(llmData.profileId);
          const slot = slotOfP(p);
          if (slot) {
            return {
              source: 'router-profile',
              badge: p.icon || '✨',
              profileName: p.name,
              profileId: p.id,
              slot,
            };
          }
        }

        // 5. Fleet 全局兜底默认
        const def = modelRouting?.defaultModel;
        if (def?.mode === 'profile' && def.profileId) {
          const p = profileById.get(def.profileId);
          const slot = slotOfP(p);
          if (slot) {
            return {
              source: 'fleet-default',
              badge: '📌',
              profileName: p.name,
              profileId: p.id,
              slot,
            };
          }
        } else if (def?.mode === 'model' && def.model?.provider && def.model?.model) {
          return {
            source: 'fleet-default',
            badge: '📌',
            profileName: t('launcherModelFleetDefault'),
            slot: def.model,
          };
        }

        // 5.5 个人助理自动模式且未设 Fleet 兜底时，回退至 deep/standard 档案
        if (isAssistantTarget && (asstCfg.mode || 'auto') === 'auto') {
          for (const pid of ['deep', 'standard']) {
            const p = profileById.get(pid);
            if (p && p.enabled !== false) {
              const slot = slotOfP(p);
              if (slot) {
                return {
                  source: 'assistant-profile',
                  badge: '🧭',
                  profileName: p.name,
                  profileId: p.id,
                  slot,
                };
              }
            }
          }
        }

        // 6. 跟随 DSH 默认（仍明牌亮出当前 DSH 默认模型名）
        return {
          source: 'dsh-default',
          badge: '○',
          profileName: t('launcherModelDshDefault'),
          slot: modelCatalog?.default ?? null,
        };
      }, [allProfiles, modelOverride, selectedTarget, effectiveRoute, modelRouting, tieringActive, activeLlm, activeLockedModelLlm, modelCatalog, assistant, t]);

      function renderModelSelectorButton() {
        const shortName = formatShortModelName(displayedModelInfo.slot);
        const effSuffix = displayedModelInfo.slot?.reasoningEffort ? ` (${displayedModelInfo.slot.reasoningEffort})` : '';
        const textLabel = displayedModelInfo.profileName && shortName
          ? `${displayedModelInfo.badge} ${displayedModelInfo.profileName} · ${shortName}${effSuffix}`
          : (shortName
            ? `${displayedModelInfo.badge} ${shortName}${effSuffix}`
            : `${displayedModelInfo.badge} ${displayedModelInfo.profileName || t('tierDefault')}`);
        const tip = displayedModelInfo.slot?.provider && displayedModelInfo.slot?.model
          ? `${displayedModelInfo.slot.provider}/${displayedModelInfo.slot.model}${effSuffix}`
          : t('routingTierUseDefault');

        const isExplicitOverride = displayedModelInfo.source === 'explicit-model' || displayedModelInfo.source === 'explicit-profile';
        return h('div', {
          key: 'model-pop-wrap',
          className: 'fleet-model-popover-wrap',
          ref: popoverWrapRef,
        }, [
          h('button', {
            key: 'btn',
            type: 'button',
            className: 'fleet-route-chip-btn',
            'data-testid': 'fleet-route-tier-chip',
            style: {
              minHeight: 30,
              padding: '3px 10px',
              borderColor: isExplicitOverride ? T.borderSelected : T.border2,
              background: isExplicitOverride ? T.brandSoft : T.bgLayer1,
              color: isExplicitOverride ? T.brand : T.label,
            },
            title: tip,
            onClick: () => setModelPopoverOpen((v) => !v),
          }, [
            h('span', { key: 'tx', style: { maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              previewLoading && !modelOverride && tieringActive ? `${textLabel} …` : textLabel),
            h('span', { key: 'ar', style: { fontSize: 10, opacity: 0.7 } }, '▾'),
          ]),

          modelPopoverOpen ? h('div', {
            key: 'pop',
            className: 'fleet-model-popover',
            'data-testid': 'fleet-launcher-model-popover',
          }, [
            h('button', {
              key: '__auto',
              type: 'button',
              className: 'fleet-model-pop-item',
              'data-active': modelOverride === null ? 'true' : 'false',
              onClick: () => {
                setModelOverride(null);
                setModelPopoverOpen(false);
              },
            }, [
              h('span', { key: 'l', style: { fontWeight: 500 } }, tieringActive ? t('launcherModelAutoSmart') : t('launcherModelAutoDefault')),
              modelOverride === null ? h('span', { key: 'ck', style: { fontWeight: 700 } }, '✓') : null,
            ]),

            activeProfiles.length > 0 ? h('div', {
              key: 'sep1',
              style: { height: 1, background: T.border1, margin: '3px 4px' },
            }) : null,

            ...activeProfiles.map((p) => {
              const isAct = modelOverride?.kind === 'profile' && modelOverride.profileId === p.id;
              const shortM = formatShortModelName(p);
              return h('button', {
                key: p.id,
                type: 'button',
                className: 'fleet-model-pop-item',
                'data-active': isAct ? 'true' : 'false',
                'data-testid': `fleet-launcher-profile-opt-${p.id}`,
                onClick: () => {
                  setModelOverride({ kind: 'profile', profileId: p.id });
                  setModelPopoverOpen(false);
                },
              }, [
                h('div', { key: 'l', style: { minWidth: 0, flex: 1 } }, [
                  h('div', { key: 'n', style: { fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${p.icon || '✨'} ${p.name}`),
                  h('div', { key: 'm', className: 'fleet-muted', style: { fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    `${shortM}${p.reasoningEffort ? ` (${p.reasoningEffort})` : ''}`),
                ]),
                isAct ? h('span', { key: 'ck', style: { fontWeight: 700, flexShrink: 0 } }, '✓') : null,
              ]);
            }),

            h('div', {
              key: 'sep2',
              style: { height: 1, background: T.border1, margin: '3px 4px' },
            }),

            h('button', {
              key: '__custom',
              type: 'button',
              className: 'fleet-model-pop-item',
              'data-active': modelOverride?.kind === 'model' ? 'true' : 'false',
              'data-testid': 'fleet-launcher-pick-any-model',
              onClick: () => {
                setModelPopoverOpen(false);
                setCustomModelPickerOpen(true);
              },
            }, [
              h('span', { key: 'l', style: { fontWeight: 500 } }, t('launcherModelPickAny')),
              h('span', { key: 'r', className: 'fleet-muted', style: { fontSize: 11 } }, '→'),
            ]),
          ]) : null,
        ]);
      }

      let submitLabel = t('launcherSubmit');
      if (pending) {
        submitLabel = t('launcherLaunching');
      } else if (selectedTarget === 'assistant' || selectedTarget === 'sandbox') {
        if (cleanText) submitLabel = t('launcherSubmitAssistant');
        else if (assistantColdStart) submitLabel = t('launcherBootstrapAssistant');
        else submitLabel = t('launcherOpenAssistant');
      } else if (lockedWorkspace) {
        const name = lockedWorkspace.title || baseNameOfPathClient(lockedWorkspace.path) || lockedWorkspace.id;
        submitLabel = (cleanText ? t('launcherSubmitTarget') : t('launcherOpenTarget')).replace('{name}', name);
      } else if (cleanText && effectiveRoute) {
        if (effectiveRoute.kind === 'assistant' || effectiveRoute.kind === 'sandbox') {
          submitLabel = effectiveRoute.isPureNav ? t('launcherOpenAssistant') : t('launcherSubmitAssistant');
        } else if (effectiveRoute.kind === 'workspace') {
          const wsObj = effectiveRoute.workspace ?? (projects ?? []).find((p) => p.id === effectiveRoute.workspaceId);
          const name = effectiveRoute.workspaceName || wsObj?.title || baseNameOfPathClient(wsObj?.path) || effectiveRoute.workspaceId;
          submitLabel = (effectiveRoute.isPureNav ? t('launcherOpenTarget') : t('launcherSubmitTarget')).replace('{name}', name);
        }
      }

      async function launch({ overrideTarget = null, draftOnly = false, forceSelect = false } = {}) {
        // 重入守卫：任何重复触发（含 pending 期间「直接进沙箱」逃逸按钮、候选按钮、草稿按钮）一律吞掉，
        // 杜绝两个会话 + 双跳转。
        if (launchInFlightRef.current) return;
        launchInFlightRef.current = true;
        try {
          return await launchOnce({ overrideTarget, draftOnly, forceSelect });
        } finally {
          launchInFlightRef.current = false;
        }
      }

      async function launchOnce({ overrideTarget = null, draftOnly = false, forceSelect = false } = {}) {
        const target = overrideTarget ?? selectedTarget;
        const clean = text.trim();

        // 空输入点选个人助理：始终打开干净新窗口（冷启动时带建档草稿）
        if (!clean && (target === 'assistant' || target === 'sandbox') && !draftOnly) {
          if (assistantColdStart) {
            setPending(true);
            setCandidates(null);
            setModelPopoverOpen(false);
            try {
              const res = await api('launch', {
                method: 'POST',
                body: { useAssistant: true, text: t('assistantBootstrapDraftPrompt'), draftOnly: true },
              });
              if (res?.mode === 'blank' && res.workspaceId) {
                navigateToWorkspaceBlank(res.workspaceId, res.draftPrompt ?? '', showMessage, blankModelHintFromResult(res));
              }
              onLaunched?.();
            } catch (e) {
              showMessage(`${e.code ?? 'LAUNCH_FAILED'}: ${e.message}`, 'error');
            } finally {
              setPending(false);
            }
            return;
          }
          if (assistantWorkspaceId) {
            let blankHint = null;
            if (modelOverride?.kind === 'profile') {
              blankHint = { profileId: modelOverride.profileId, force: true };
            } else if (modelOverride?.kind === 'model') {
              blankHint = { model: modelOverride.model, force: true };
            }
            if (blankHint) setModelOverride(null);
            navigateToWorkspaceBlank(assistantWorkspaceId, '', showMessage, blankHint);
            return;
          }
        }

        // 选定了具体工作区（或已登记的个人助理）且输入框为空 → 0ms 直接切进空白会话
        if (!clean && target !== 'smart' && target !== 'sandbox' && (target !== 'assistant' || assistantWorkspaceId)) {
          const blankWsId = target === 'assistant' ? assistantWorkspaceId : target;
          let blankHint = null;
          if (modelOverride?.kind === 'profile') {
            blankHint = { profileId: modelOverride.profileId, force: true };
          } else if (modelOverride?.kind === 'model') {
            blankHint = { model: modelOverride.model, force: true };
          }
          if (blankHint) setModelOverride(null);
          navigateToWorkspaceBlank(blankWsId, '', showMessage, blankHint);
          return;
        }

        setPending(true);
        setCandidates(null);
        setModelPopoverOpen(false);
        try {
          let resolvedLlm = activeLlm;
          if (target === 'smart' && clean && !resolvedLlm && !isPureNameShortcut) {
            const inflight = previewPromiseRef.current;
            if (inflight && inflight.text === clean) {
              const awaited = await Promise.race([
                inflight.promise.catch(() => null),
                new Promise((r) => setTimeout(() => r(null), 4500)),
              ]);
              if (awaited && latestTextRef.current === clean) {
                resolvedLlm = awaited;
              }
            }
          }

          let resolvedLockedLlm = activeLockedModelLlm;
          if (target !== 'smart' && clean && !resolvedLockedLlm && !modelOverride) {
            const inflightLocked = lockedPreviewPromiseRef.current;
            if (inflightLocked && inflightLocked.target === target && inflightLocked.text === clean) {
              const awaited = await Promise.race([
                inflightLocked.promise.catch(() => null),
                new Promise((r) => setTimeout(() => r(null), 3500)),
              ]);
              if (awaited && latestTextRef.current === clean) {
                resolvedLockedLlm = awaited;
              }
            }
          }

          const lastSug = lastLlmSuggestionRef.current;
          const activeSugSrc = target === 'smart' ? resolvedLlm : resolvedLockedLlm;
          const routeSuggestion = (lastSug && lastSug.text === clean)
            ? { workspaceId: lastSug.workspaceId, tier: lastSug.tier ?? null, profileId: lastSug.profileId ?? null }
            : (activeSugSrc && activeSugSrc.source === 'llm'
              ? {
                workspaceId: activeSugSrc.workspaceId ?? (target === 'smart' ? 'assistant' : target),
                tier: activeSugSrc.tier ?? null,
                profileId: activeSugSrc.profileId ?? null,
              }
              : null);

          let explicitProfileId = null;
          let explicitModel = null;
          if (modelOverride?.kind === 'profile') {
            explicitProfileId = modelOverride.profileId;
          } else if (modelOverride?.kind === 'model') {
            explicitModel = modelOverride.model;
          }

          let finalUseAssistant = target === 'assistant' || target === 'sandbox';
          let finalUseSandbox = false;
          let finalWorkspaceId = target !== 'smart' && target !== 'sandbox' && target !== 'assistant' ? target : null;
          let preRouted = null;

          if (target === 'smart' && resolvedLlm && resolvedLlm.source !== 'fallback' && (resolvedLlm.kind === 'workspace' || resolvedLlm.kind === 'sandbox' || resolvedLlm.kind === 'assistant')) {
            finalUseAssistant = resolvedLlm.kind === 'assistant' || resolvedLlm.kind === 'sandbox' || resolvedLlm.workspaceId === 'assistant' || resolvedLlm.workspaceId === 'sandbox';
            finalUseSandbox = false;
            finalWorkspaceId = finalUseAssistant ? null : resolvedLlm.workspaceId;
            const fromRouterProfile = !resolvedLlm.modelSource || resolvedLlm.modelSource === 'router-profile';
            preRouted = {
              matchReason: resolvedLlm.matchReason ?? (finalUseAssistant ? 'assistant' : 'llm'),
              isPureNav: Boolean(resolvedLlm.isPureNav),
              source: resolvedLlm.source,
              ...(resolvedLlm.modelSource ? { modelSource: resolvedLlm.modelSource } : {}),
              ...(fromRouterProfile && resolvedLlm.tier ? { tier: resolvedLlm.tier } : {}),
              ...(fromRouterProfile && resolvedLlm.profileId ? { profileId: resolvedLlm.profileId } : {}),
              ...(Number.isFinite(resolvedLlm.latencyMs) ? { latencyMs: resolvedLlm.latencyMs } : {}),
            };
          } else if (target !== 'smart' && resolvedLockedLlm && resolvedLockedLlm.source === 'llm') {
            const fromRouterProfile = !resolvedLockedLlm.modelSource || resolvedLockedLlm.modelSource === 'router-profile';
            preRouted = {
              matchReason: finalUseAssistant ? 'assistant' : 'explicit',
              isPureNav: false,
              source: resolvedLockedLlm.source,
              ...(resolvedLockedLlm.modelSource ? { modelSource: resolvedLockedLlm.modelSource } : {}),
              ...(fromRouterProfile && resolvedLockedLlm.tier ? { tier: resolvedLockedLlm.tier } : {}),
              ...(fromRouterProfile && resolvedLockedLlm.profileId ? { profileId: resolvedLockedLlm.profileId } : {}),
              ...(Number.isFinite(resolvedLockedLlm.latencyMs) ? { latencyMs: resolvedLockedLlm.latencyMs } : {}),
            };
          }

          const body = {
            text: clean,
            workspaceId: finalWorkspaceId,
            useSandbox: finalUseSandbox,
            useAssistant: finalUseAssistant,
            botIds: attachedBotId ? [attachedBotId] : [],
            ...(explicitProfileId ? { profileId: explicitProfileId } : {}),
            ...(explicitModel ? { model: explicitModel } : {}),
            routeSuggestion,
            preRouted,
            draftOnly,
            forceSelect,
          };
          const res = await api('launch', { method: 'POST', body });
          if (res?.mode === 'candidates') {
            setCandidates(res);
            return;
          }
          setText('');
          setCandidates(null);
          setLlmPreview(null);
          setLockedModelPreview(null);
          setModelOverride(null);
          lastLlmSuggestionRef.current = null;
          if (target === 'smart' || res?.isSandbox || res?.isAssistant) {
            recordRoutedJump({
              sessionId: res?.sessionId ?? null,
              workspaceId: res?.workspaceId ?? null,
              workspaceName: res?.workspaceName ?? '',
              isSandbox: Boolean(res?.isSandbox),
              isAssistant: Boolean(res?.isAssistant),
              mode: res?.mode ?? 'session',
              matchReason: res?.matchReason ?? (res?.isAssistant ? 'assistant' : (res?.isSandbox ? 'sandbox' : 'name')),
            });
          }
          if (res?.mode === 'blank') {
            navigateToWorkspaceBlank(res.workspaceId, res.draftPrompt ?? '', showMessage, blankModelHintFromResult(res));
          } else if (res?.mode === 'session' && res.sessionId) {
            navigateToSession(res.sessionId, {
              workspaceId: res.workspaceId,
              workspaceName: res.workspaceName,
              title: res.title,
            }, showMessage);
          }
          onLaunched?.();
        } catch (e) {
          showMessage(`${e.code ?? 'LAUNCH_FAILED'}: ${e.message}`, 'error');
        } finally {
          setPending(false);
        }
      }

      const showPreviewBar = cleanText.length > 0 || selectedTarget !== 'smart';

      return h('div', { className: 'fleet-launcher', 'data-testid': 'fleet-omni-launcher' }, [
        h('div', { key: 'hd', className: 'fleet-between', style: { marginBottom: 8 } }, [
          h('div', { key: 'l' }, [
            h('div', { key: 't', style: { fontSize: 15, fontWeight: 600 } }, t('launcherTitle')),
            h('div', { key: 's', className: 'fleet-muted' }, t('launcherHint')),
          ]),
        ]),

        // 目标快速选择胶囊条（二元模型：智能路由 / 个人助理 / 具体项目工作区）
        h('div', { key: 'pills', className: 'fleet-scroll-row', style: { marginBottom: 10 } }, [
          h('button', {
            key: 'smart', type: 'button', className: 'fleet-target-pill',
            'data-active': selectedTarget === 'smart' ? 'true' : 'false',
            onClick: () => { setSelectedTarget('smart'); setCandidates(null); },
          }, t('launcherSmartRoute')),
          h('button', {
            key: 'assistant', type: 'button', className: 'fleet-target-pill',
            'data-testid': 'fleet-launcher-target-assistant',
            'data-active': selectedTarget === 'assistant' ? 'true' : 'false',
            onClick: () => { setSelectedTarget(selectedTarget === 'assistant' ? 'smart' : 'assistant'); setCandidates(null); },
          }, t('launcherAssistant')),
          quickWorkspaces.map((ws) => h('button', {
            key: ws.id, type: 'button', className: 'fleet-target-pill',
            'data-active': selectedTarget === ws.id ? 'true' : 'false',
            onClick: () => { setSelectedTarget(selectedTarget === ws.id ? 'smart' : ws.id); setCandidates(null); },
          }, ws.title || ws.id)),
        ]),

        h('textarea', {
          key: 'ta',
          className: 'fleet-textarea',
          'data-testid': 'fleet-launcher-input',
          placeholder: t('launcherPlaceholder'),
          value: text,
          disabled: pending,
          onChange: (e) => { setText(e.target.value); if (candidates) setCandidates(null); },
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
              e.preventDefault();
              launch();
            }
          },
        }),

        showPreviewBar ? h('div', { key: 'preview', className: 'fleet-route-preview', 'data-testid': 'fleet-route-preview' }, (() => {
          if (selectedTarget === 'assistant') {
            return [
              h('span', { key: 'msg' }, t('routeLockedAssistant')),
              h(Button, { key: 'rst', small: true, ghost: true, onClick: () => setSelectedTarget('smart') }, t('routeUnlockBtn')),
            ];
          }
          if (selectedTarget === 'sandbox') {
            return [
              h('span', { key: 'msg' }, t('routeLockedSandbox') + (activeLockedModelLlm?.reason ? `（${activeLockedModelLlm.reason}）` : '')),
              h(Button, { key: 'rst', small: true, ghost: true, onClick: () => setSelectedTarget('smart') }, t('routeUnlockBtn')),
            ];
          }
          if (lockedWorkspace) {
            const wsName = lockedWorkspace.title || baseNameOfPathClient(lockedWorkspace.path) || lockedWorkspace.id;
            return [
              h('span', { key: 'msg' }, t('routeLockedWorkspace').replace('{name}', wsName) + (activeLockedModelLlm?.reason ? `（${activeLockedModelLlm.reason}）` : '')),
              h(Button, { key: 'rst', small: true, ghost: true, onClick: () => setSelectedTarget('smart') }, t('routeUnlockBtn')),
            ];
          }
          if (isPureNameShortcut && namePreview?.workspace) {
            const wsName = namePreview.workspace.title || baseNameOfPathClient(namePreview.workspace.path);
            return [
              h('span', { key: 'msg' }, t('routePreviewPureNav').replace('{name}', wsName)),
              h('span', { key: 'hint', className: 'fleet-muted' }, t('routePreviewOverrideHint')),
            ];
          }
          if (activeLlm?.kind === 'workspace') {
            const wsName = activeLlm.workspaceName || activeLlm.workspace?.title || activeLlm.workspaceId;
            const msg = activeLlm.isPureNav
              ? t('routePreviewPureNav').replace('{name}', wsName)
              : (activeLlm.source === 'fallback'
                ? t('routePreviewByName').replace('{name}', wsName)
                : t('routePreviewByLlm').replace('{name}', wsName).replace('{reason}', activeLlm.reason || 'AI'));
            return [
              h('span', { key: 'msg' }, msg),
              h('span', { key: 'hint', className: 'fleet-muted' }, t('routePreviewOverrideHint')),
            ];
          }
          if (activeLlm?.kind === 'assistant' || activeLlm?.kind === 'sandbox') {
            const msg = activeLlm.reason
              ? `${t('routePreviewAssistant')}（${activeLlm.reason}）`
              : t('routePreviewAssistantDefault');
            return [
              h('span', { key: 'msg' }, msg),
              activeLlm.routerDegraded
                ? h('span', { key: 'deg', className: 'fleet-muted', title: activeLlm.routerError || '' }, `（${t('routePreviewDegradedTag')}）`)
                : null,
              h('span', { key: 'hint', className: 'fleet-muted' }, t('routePreviewOverrideHint')),
            ];
          }
          if (activeLlm?.kind === 'candidates') {
            return [
              h('span', { key: 'lbl' }, t('routePreviewCandidates')),
              h('div', { key: 'chips', className: 'fleet-row', style: { gap: 5 } }, activeLlm.candidates.map((c) => h('button', {
                key: c.workspaceId,
                type: 'button',
                className: 'fleet-route-chip-btn',
                onClick: () => { setSelectedTarget(c.workspaceId === 'sandbox' || c.workspaceId === 'assistant' ? 'assistant' : c.workspaceId); setCandidates(null); },
              }, (c.isAssistant || c.isSandbox) ? t('launcherAssistant') : c.workspaceName))),
            ];
          }
          if (namePreview?.kind === 'workspace') {
            const wsName = namePreview.workspace.title || baseNameOfPathClient(namePreview.workspace.path);
            return [
              h('span', { key: 'msg' }, t('routePreviewByName').replace('{name}', wsName)),
              previewLoading ? h('span', { key: 'th', className: 'fleet-muted' }, t('routePreviewThinking')) : null,
              h('span', { key: 'hint', className: 'fleet-muted' }, t('routePreviewOverrideHint')),
            ];
          }
          if (namePreview?.kind === 'candidates') {
            return [
              h('span', { key: 'lbl' }, t('routePreviewCandidates')),
              h('div', { key: 'chips', className: 'fleet-row', style: { gap: 5 } }, namePreview.candidates.map((c) => h('button', {
                key: c.workspaceId,
                type: 'button',
                className: 'fleet-route-chip-btn',
                onClick: () => { setSelectedTarget(c.workspaceId === 'sandbox' || c.workspaceId === 'assistant' ? 'assistant' : c.workspaceId); setCandidates(null); },
              }, (c.isAssistant || c.isSandbox) ? t('launcherAssistant') : c.workspaceName))),
            ];
          }
          if (previewLoading) {
            return [
              h('span', { key: 'msg' }, t('routePreviewThinking')),
            ];
          }
          return [
            h('span', { key: 'msg', className: 'fleet-muted' }, routerEnabled ? t('routePreviewSmartReady') : t('routePreviewAssistantDefault')),
            h('span', { key: 'hint', className: 'fleet-muted' }, t('routePreviewOverrideHint')),
          ];
        })()) : null,

        h('div', { key: 'foot', className: 'fleet-between', style: { marginTop: 10 } }, [
          h('div', { key: 'left', className: 'fleet-row' }, (() => {
            const items = [renderModelSelectorButton()];
            const allAttachable = Array.isArray(bots) && bots.length > 0 ? bots : (experts ?? []);
            if (allAttachable.length > 0) {
              const expertOpts = allAttachable.filter((b) => b.kind === 'expert');
              const projectOpts = allAttachable.filter((b) => b.kind === 'project');
              items.push(h('select', {
                key: 'bot',
                className: 'fleet-select',
                'data-testid': 'fleet-launcher-bot',
                style: { width: 'auto', minHeight: 30, fontSize: 12, padding: '3px 8px' },
                value: attachedBotId,
                onChange: (e) => setAttachedBotId(e.target.value),
              }, [
                h('option', { key: 'none', value: '' }, `${t('launcherExpertLabel')}：${t('launcherExpertNone')}`),
                expertOpts.length > 0 ? h('optgroup', { key: 'og-exp', label: t('atCategoryExperts') },
                  expertOpts.map((b) => h('option', { key: b.id, value: b.id }, `@${b.name}`))) : null,
                projectOpts.length > 0 ? h('optgroup', { key: 'og-proj', label: t('atCategoryProjects') },
                  projectOpts.map((b) => h('option', { key: b.id, value: b.id }, `@${b.name}`))) : null,
              ]));
            }
            return items;
          })()),
          h('div', { key: 'right', className: 'fleet-row' }, [
            pending && selectedTarget === 'smart' ? h(Button, {
              key: 'qs', small: true, ghost: true,
              // 路由较慢时的逃逸按钮：直接转交个人助理（launch() 有重入守卫防重复创建）。
              onClick: () => launch({ overrideTarget: 'assistant' }),
            }, t('launcherQuickAssistant')) : null,
            h(Button, {
              key: 'draft', small: true, ghost: true, disabled: pending,
              testid: 'fleet-launcher-draft',
              onClick: () => launch({ draftOnly: true }),
            }, t('launcherDraft')),
            h(Button, {
              key: 'go', primary: true, pending,
              testid: 'fleet-launcher-submit',
              onClick: () => launch(),
            }, submitLabel),
          ]),
        ]),

        candidates?.candidates?.length > 0 ? h('div', {
          key: 'cands',
          'data-testid': 'fleet-launcher-candidates',
          style: { marginTop: 10, paddingTop: 10, borderTop: `1px solid ${T.border1}` },
        }, [
          h('div', { key: 'ct', className: 'fleet-muted', style: { marginBottom: 6 } }, t('launcherCandidatesTitle')),
          h('div', { key: 'cl', className: 'fleet-row' }, candidates.candidates.map((c) => h(Button, {
            key: c.workspaceId, small: true,
            onClick: () => launch({ overrideTarget: c.workspaceId, forceSelect: true }),
          }, c.workspaceName))),
        ]) : null,

        customModelPickerOpen ? h(ModelPickerModal, {
          key: 'custom-mp',
          t,
          title: t('launcherModelPickAnyTitle'),
          catalog: modelCatalog,
          value: modelOverride?.kind === 'model' ? modelOverride.model : displayedModelInfo.slot,
          allowClear: true,
          clearLabel: t('launcherModelResetAuto'),
          onClose: () => setCustomModelPickerOpen(false),
          onSelect: (slot) => {
            setCustomModelPickerOpen(false);
            setModelOverride(slot ? { kind: 'model', model: slot } : null);
          },
        }) : null,
      ]);
    }

    // ---- 2. 会话与任务动态（进行中 / 未读 / 待拍板 + 近期已完成含沙箱）----
    function isSubagentLiveSession(sid, liveMeta, liveSessionIdSet) {
      if (liveMeta?.origin === 'subagent') return true;
      // DSH SessionListState: byId 同时包含主列表行与 retained subagent 兜底行；仅 ids 表示宿主主会话列表成员。
      if (liveSessionIdSet && liveSessionIdSet.size > 0 && !liveSessionIdSet.has(sid)) return true;
      return false;
    }

    function LiveFocusSection({ t, home, liveSessionsMap, liveSessionIds, liveStatusMap, showMessage }) {
      const [showAllRecent, setShowAllRecent] = React.useState(false);
      const activeSessions = home?.activeSessions ?? [];
      const controlRootNorm = normalizePath(home?.controlRoot ?? '');
      const sandboxNorm = normalizePath(home?.sandboxWorkspacePath ?? '');
      const assistantNorm = normalizePath(home?.assistantWorkspacePath ?? '');

      const { urgent, recentDone } = React.useMemo(() => {
        const liveSessionIdSet = Array.isArray(liveSessionIds) && liveSessionIds.length > 0
          ? new Set(liveSessionIds)
          : null;
        const byId = new Map();
        for (const s of activeSessions) {
          if (s?.origin === 'subagent') continue;
          if (liveSessionsMap?.[s.sessionId]?.origin === 'subagent') continue;
          byId.set(s.sessionId, {
            ...s,
            updatedAtMs: s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0,
          });
        }
        if (liveStatusMap && typeof liveStatusMap.forEach === 'function') {
          liveStatusMap.forEach((st, sid) => {
            if (!st) return;
            const hostRow = byId.get(sid);
            const liveMeta = liveSessionsMap?.[sid];
            if (liveMeta?.origin === 'subagent') {
              byId.delete(sid);
              return;
            }
            if (!hostRow && isSubagentLiveSession(sid, liveMeta, liveSessionIdSet)) return;
            if (liveMeta?.blank) return;
            if (!hostRow && (!liveMeta || !liveMeta.cwd)) return;
            if (liveMeta?.cwd && controlRootNorm && normalizePath(liveMeta.cwd) === controlRootNorm) return;
            if (typeof liveMeta?.title === 'string' && liveMeta.title.startsWith('[fleet-internal]')) return;
            const waitingUser = Boolean(st.pendingInteraction);
            const completionFailed = Boolean(st.completionFailed);
            const completionUnread = Boolean(st.completionUnread);
            const running = Boolean(st.running);
            const cwdNorm = normalizePath(liveMeta?.cwd ?? hostRow?.cwd ?? '');
            const isAssistant = hostRow?.isAssistant ?? Boolean(assistantNorm && cwdNorm === assistantNorm);
            const isSandbox = hostRow?.isSandbox ?? (!isAssistant && Boolean(sandboxNorm && cwdNorm === sandboxNorm));
            const cachedMeta = cwdNorm ? workspaceMetaCache.get(cwdNorm) : null;
            const workspaceName = hostRow?.workspaceName
              ?? (isAssistant ? t('headerAssistantLabel') : (isSandbox ? 'fleet-sandbox' : (cachedMeta?.title || baseNameOfPathClient(liveMeta?.cwd) || 'Session')));
            const updatedAtMs = hostRow?.updatedAtMs || Number(liveMeta?.updatedAt ?? 0);
            byId.set(sid, {
              sessionId: sid,
              workspaceId: hostRow?.workspaceId ?? cachedMeta?.id ?? null,
              workspaceName,
              isSandbox,
              isAssistant,
              title: hostRow?.title ?? liveMeta?.displayTitle ?? liveMeta?.title ?? sid,
              waitingUser,
              completionFailed,
              completionUnread,
              running,
              pendingQuestion: waitingUser ? (hostRow?.pendingQuestion ?? null) : null,
              lastSummary: hostRow?.lastSummary ?? null,
              updatedAt: hostRow?.updatedAt ?? (updatedAtMs ? new Date(updatedAtMs).toISOString() : null),
              updatedAtMs,
            });
          });
        }
        const all = [...byId.values()];
        const urg = all
          .filter((x) => x.waitingUser || x.completionFailed || x.completionUnread || x.running)
          .sort((a, b) => {
            const rank = (x) => (x.waitingUser ? 0 : x.completionFailed ? 1 : x.completionUnread ? 2 : 3);
            const rDiff = rank(a) - rank(b);
            return rDiff !== 0 ? rDiff : b.updatedAtMs - a.updatedAtMs;
          })
          .slice(0, 6);
        const rec = all
          .filter((x) => !x.waitingUser && !x.completionFailed && !x.completionUnread && !x.running)
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          .slice(0, 12);
        return { urgent: urg, recentDone: rec };
      }, [activeSessions, liveSessionsMap, liveSessionIds, liveStatusMap, controlRootNorm, sandboxNorm, assistantNorm, t]);

      if (urgent.length === 0 && recentDone.length === 0) return null;

      const visibleRecent = showAllRecent ? recentDone : recentDone.slice(0, 5);
      const totalCount = urgent.length + recentDone.length;

      return h('div', { 'data-testid': 'fleet-live-sessions', style: { marginBottom: 14 } }, [
        h('h2', { key: 'h', className: 'fleet-h2', style: { marginTop: 4 } }, `${t('liveSectionTitle')}（${totalCount}）`),
        ...urgent.map((s) => {
          const cardCls = (s.waitingUser || s.completionFailed)
            ? 'fleet-card fleet-card-interactive fleet-card-warn'
            : s.completionUnread
              ? 'fleet-card fleet-card-interactive fleet-card-success'
              : 'fleet-card fleet-card-interactive fleet-card-brand';
          const badgeTone = (s.waitingUser || s.completionFailed) ? 'warn' : s.completionUnread ? 'active' : 'info';
          const badgeText = s.waitingUser
            ? t('liveWaitingBadge')
            : s.completionFailed
              ? t('liveFailedBadge')
              : s.completionUnread
                ? t('liveUnreadBadge')
                : t('liveRunningBadge');
          const wsLabel = s.isAssistant ? t('headerAssistantBadge') : (s.isSandbox ? t('headerSandboxBadge') : `📁 ${s.workspaceName}`);
          const wsTone = s.isAssistant ? 'info' : (s.isSandbox ? 'warn' : 'neutral');
          return h('div', {
            key: s.sessionId,
            className: cardCls,
            style: { padding: '10px 13px' },
            onClick: () => navigateToSession(s.sessionId, { workspaceId: s.workspaceId, workspaceName: s.workspaceName, title: s.title }, showMessage),
          }, [
            h('div', { key: 'r1', className: 'fleet-between' }, [
              h('div', { key: 'l', className: 'fleet-row', style: { minWidth: 0, flex: 1 } }, [
                h(Chip, { key: 'b', tone: badgeTone }, badgeText),
                h(Chip, { key: 'w', tone: wsTone }, wsLabel),
                h('strong', { key: 't', style: { fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, s.title),
              ]),
              h(Button, {
                key: 'go', small: true, primary: s.waitingUser || s.completionUnread,
                onClick: (e) => {
                  e.stopPropagation();
                  navigateToSession(s.sessionId, { workspaceId: s.workspaceId, workspaceName: s.workspaceName, title: s.title }, showMessage);
                },
              }, t('liveResumeBtn')),
            ]),
            (s.pendingQuestion || s.lastSummary) ? h('p', { key: 'sum', className: 'fleet-sub', style: { marginTop: 5 } },
              s.pendingQuestion || s.lastSummary) : null,
          ]);
        }),
        recentDone.length > 0 ? h('div', { key: 'recent', 'data-testid': 'fleet-recent-sessions' }, [
          urgent.length > 0 ? h('div', { key: 'sub', className: 'fleet-muted', style: { margin: '8px 0 6px', fontWeight: 500 } }, t('liveRecentSubheading')) : null,
          ...visibleRecent.map((s) => {
            const wsLabel = s.isAssistant ? t('headerAssistantBadge') : (s.isSandbox ? t('headerSandboxBadge') : `📁 ${s.workspaceName}`);
            const wsTone = s.isAssistant ? 'info' : (s.isSandbox ? 'warn' : 'neutral');
            const timeStr = formatTime(s.updatedAt, t);
            return h('div', {
              key: s.sessionId,
              className: 'fleet-card fleet-card-interactive',
              style: { padding: '9px 13px' },
              onClick: () => navigateToSession(s.sessionId, { workspaceId: s.workspaceId, workspaceName: s.workspaceName, title: s.title }, showMessage),
            }, [
              h('div', { key: 'r1', className: 'fleet-between' }, [
                h('div', { key: 'l', className: 'fleet-row', style: { minWidth: 0, flex: 1 } }, [
                  h(Chip, { key: 'b', tone: 'neutral' }, t('liveCompletedBadge')),
                  h(Chip, { key: 'w', tone: wsTone }, wsLabel),
                  h('strong', { key: 't', style: { fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, s.title),
                ]),
                h('div', { key: 'r', className: 'fleet-row', style: { flexShrink: 0 } }, [
                  timeStr ? h('span', { key: 'tm', className: 'fleet-muted' }, timeStr) : null,
                  h(Button, {
                    key: 'go', small: true, ghost: true,
                    onClick: (e) => {
                      e.stopPropagation();
                      navigateToSession(s.sessionId, { workspaceId: s.workspaceId, workspaceName: s.workspaceName, title: s.title }, showMessage);
                    },
                  }, t('liveViewBtn')),
                ]),
              ]),
              s.lastSummary ? h('p', { key: 'sum', className: 'fleet-sub', style: { marginTop: 4 } }, s.lastSummary) : null,
            ]);
          }),
          recentDone.length > 5 ? h('div', { key: 'more', style: { display: 'flex', justifyContent: 'center', marginTop: 4 } }, [
            h(Button, {
              key: 'btn', small: true, ghost: true,
              onClick: () => setShowAllRecent((v) => !v),
            }, showAllRecent ? t('liveShowLess') : t('liveShowMore').replace('{count}', String(recentDone.length))),
          ]) : null,
        ]) : null,
      ]);
    }

    // ---- 3. 项目记忆全貌与脉搏（含待办/脏改动直带草稿 + 按需 ✨ AI 梳理简报）----
    function ProjectsPanoramaSection({ t, projects, advisor, onNavigate, onPulseRefreshed, onRefreshAdvisor, advisorPending, showMessage }) {
      const [pulsePending, setPulsePending] = React.useState(false);
      const [advisorOpen, setAdvisorOpen] = React.useState(false);
      const adopted = (projects ?? []).filter((p) => p.adopted);

      async function refreshPulse() {
        setPulsePending(true);
        try {
          await api('pulse/refresh', { method: 'POST' });
          await onPulseRefreshed?.();
        } catch (e) {
          showMessage(`${e.code ?? 'PULSE_FAILED'}: ${e.message}`, 'error');
        } finally {
          setPulsePending(false);
        }
      }

      async function handleRunAdvisor() {
        const ok = await onRefreshAdvisor?.();
        if (ok !== false) setAdvisorOpen(true);
      }

      function handleAdvisorItem(item) {
        if (item.sessionId && !item.prompt) {
          navigateToSession(item.sessionId, { workspaceId: item.workspaceId, workspaceName: item.workspaceName, title: item.title }, showMessage);
          return;
        }
        if (item.workspaceId) {
          navigateToWorkspaceBlank(item.workspaceId, item.prompt ?? '', showMessage);
        }
      }

      const advisorItems = advisor?.items ?? [];

      return h('div', { 'data-testid': 'fleet-panorama', style: { marginTop: 18 } }, [
        h('div', { key: 'h', className: 'fleet-between', style: { marginBottom: 10 } }, [
          h('h2', { key: 't', className: 'fleet-h2', style: { margin: 0 } }, t('panoramaSectionTitle')),
          h('div', { key: 'acts', className: 'fleet-row' }, [
            (advisor && !advisorOpen) ? h(Button, {
              key: 'view-adv', small: true, ghost: true,
              onClick: () => setAdvisorOpen(true),
            }, t('advisorViewLastBtn')) : null,
            h(Button, {
              key: 'adv', small: true, ghost: true, pending: advisorPending,
              testid: 'fleet-advisor-btn', onClick: handleRunAdvisor,
            }, advisorPending ? t('advisorRefreshing') : t('advisorRefreshBtn')),
            h(Button, {
              key: 'r', small: true, pending: pulsePending,
              onClick: refreshPulse, testid: 'fleet-pulse-refresh',
            }, t('pulseRefreshButton')),
          ]),
        ]),

        (advisorOpen && advisor) ? h('div', {
          key: 'advisor-panel',
          className: 'fleet-card fleet-card-brand',
          'data-testid': 'fleet-advisor',
          style: { marginBottom: 12 },
        }, [
          h('div', { key: 'ah', className: 'fleet-between', style: { marginBottom: 8 } }, [
            h('div', { key: 'l', className: 'fleet-row' }, [
              h('strong', { key: 't', style: { fontSize: 13.5 } }, t('advisorPanelTitle')),
              h(Chip, { key: 'src', tone: advisor.source === 'llm' ? 'info' : 'neutral' },
                advisor.source === 'llm' ? t('advisorSourceLlm') : t('advisorSourceDet')),
            ]),
            h(Button, { key: 'cls', small: true, ghost: true, onClick: () => setAdvisorOpen(false) }, t('advisorCollapseBtn')),
          ]),
          advisor.headline ? h('div', { key: 'hl', className: 'fleet-banner fleet-banner-ok', style: { marginBottom: 8 } }, advisor.headline) : null,
          advisorItems.length === 0
            ? h('div', { key: 'empty', className: 'fleet-muted' }, t('advisorEmpty'))
            : advisorItems.map((item, idx) => {
              const pTone = item.priority === 'high' ? 'warn' : item.priority === 'medium' ? 'info' : 'neutral';
              const pLabel = item.priority === 'high' ? t('advisorPriorityHigh') : item.priority === 'medium' ? t('advisorPriorityMedium') : t('advisorPriorityNormal');
              const btnText = (item.sessionId && !item.prompt) ? t('liveResumeBtn') : t('advisorDraftBtn');
              return h('div', {
                key: item.id ?? `adv-${idx}`,
                style: {
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${T.border1}`,
                  background: T.bgBase,
                  marginTop: idx > 0 ? 6 : 0,
                },
              }, [
                h('div', { key: 'r1', className: 'fleet-between' }, [
                  h('div', { key: 'l', className: 'fleet-row', style: { minWidth: 0, flex: 1 } }, [
                    h(Chip, { key: 'p', tone: pTone }, pLabel),
                    item.workspaceName ? h(Chip, { key: 'w' }, item.workspaceName) : null,
                    h('strong', { key: 't', style: { fontSize: 13 } }, item.title),
                  ]),
                  h(Button, {
                    key: 'go', small: true, primary: item.priority === 'high',
                    onClick: () => handleAdvisorItem(item),
                  }, btnText),
                ]),
                (item.reason || item.detail) ? h('p', { key: 'd', className: 'fleet-sub', style: { marginTop: 4 } }, item.reason || item.detail) : null,
              ]);
            }),
        ]) : null,

        adopted.length === 0
          ? h('div', { key: 'empty', className: 'fleet-empty-box' }, [
            h('p', { key: 'p', style: { margin: '0 0 8px' } }, t('panoramaEmpty')),
            h(Button, { key: 'go', small: true, onClick: () => onNavigate?.('workspaces') }, t('panoramaEmptyAction')),
          ])
          : h('div', { key: 'grid', className: 'fleet-panorama-grid' }, adopted.map((p) => {
            const dirty = p.pulse?.dirtyCount ?? 0;
            const summaryList = p.nowDigest?.summaryItems ?? [];
            const todoList = p.nowDigest?.todoItems ?? [];
            return h('div', { key: p.id, className: 'fleet-card', style: { marginBottom: 0, display: 'flex', flexDirection: 'column', gap: 8 } }, [
              h('div', { key: 'top', className: 'fleet-between' }, [
                h('strong', { key: 'n', style: { fontSize: 14 } }, p.title),
                h('div', { key: 'chips', className: 'fleet-row' }, [
                  p.pulse ? (dirty > 0
                    ? h('button', {
                      key: 'd',
                      type: 'button',
                      className: 'fleet-chip fleet-chip-warn fleet-chip-btn',
                      'data-testid': `fleet-pulse-dirty-${p.id}`,
                      title: t('panoramaDirtyHint'),
                      onClick: () => navigateToWorkspaceBlank(
                        p.id,
                        '请检查当前工作区的未提交改动（git status / git diff），汇报现状并给出收尾建议。',
                        showMessage,
                      ),
                    }, `${dirty} ${t('pulseDirty')} ↗`)
                    : h(Chip, { key: 'c', tone: 'active', testid: `fleet-pulse-clean-${p.id}` }, t('pulseClean'))) : null,
                  p.memoryEnabled ? h(Chip, { key: 'm', tone: 'info' }, t('memEnabledCountChip').replace('{count}', String(p.memoryDocCount ?? 0))) : null,
                ]),
              ]),
              summaryList.length > 0
                ? h('div', { key: 'now', style: { fontSize: 12.5, color: T.label2, lineHeight: 1.5 } },
                  summaryList.slice(0, 2).map((line, i) => h('div', { key: i }, `• ${line}`)))
                : h('div', { key: 'desc', className: 'fleet-muted' }, p.routingProfile || t('panoramaNoNow')),
              todoList.length > 0
                ? h('div', { key: 'todos', style: { display: 'grid', gap: 2 } },
                  todoList.slice(0, 3).map((todo, i) => h('button', {
                    key: i,
                    type: 'button',
                    className: 'fleet-todo-btn',
                    'data-testid': 'fleet-panorama-todo',
                    title: t('panoramaDraftHint'),
                    onClick: () => navigateToWorkspaceBlank(
                      p.id,
                      `结合本项目 .memory/NOW.md 的上下文，我们来推进这项待办：${todo}`,
                      showMessage,
                    ),
                  }, [
                    h('span', { key: 'txt', style: { minWidth: 0, flex: 1 } }, `□ ${todo}`),
                    h('span', { key: 'h', className: 'fleet-todo-hint' }, t('panoramaDraftHint')),
                  ])))
                : null,
              h('div', { key: 'acts', className: 'fleet-row', style: { marginTop: 'auto', paddingTop: 4 } }, [
                p.latestSessionId ? h(Button, {
                  key: 'cont', small: true,
                  onClick: () => navigateToSession(p.latestSessionId, { workspaceId: p.id, workspaceName: p.title }, showMessage),
                }, t('panoramaContinueBtn')) : null,
                h(Button, {
                  key: 'new', small: true, primary: !p.latestSessionId,
                  onClick: () => navigateToWorkspaceBlank(p.id, '', showMessage),
                }, t('panoramaNewChatBtn')),
              ]),
            ]);
          })),
      ]);
    }

    // ---- 主面板（FleetPanel）----
    function FleetPanel({ useSessions, useSessionStatus }) {
      const liveSessionsState = typeof useSessions === 'function' ? useSessions((s) => s) : null;
      const liveStatusMap = typeof useSessionStatus === 'function' ? useSessionStatus((m) => m) : null;
      const t = localeRef.t;

      const [status, setStatus] = React.useState(null);
      const [home, setHome] = React.useState(null);
      const [bots, setBots] = React.useState([]);
      const [panelView, setPanelView] = React.useState('home');
      const [error, setError] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [notice, setNotice] = React.useState(null);
      const [initView, setInitView] = React.useState(false);
      const [advisorPending, setAdvisorPending] = React.useState(false);
      const noticeTimerRef = React.useRef(null);

      const load = React.useCallback(async () => {
        setError(null);
        try {
          const s = await api('status');
          setStatus(s);
          if (s.initialized && !initView) {
            const [hData, bData] = await Promise.all([
              api('home'),
              api('fleet-bots').catch(() => ({ bots: [] })),
            ]);
            setHome(hData);
            setBots(Array.isArray(bData?.bots) ? bData.bots : []);
            syncWorkspaceMetaCache(hData, hData?.router ?? null);
            if (hData) {
              syncBrowserNotifications(hData.notifications, {
                browserEnabled: hData.assistant?.notifications?.browserEnabled !== false,
                soundEnabled: hData.assistant?.notifications?.soundEnabled !== false,
                assistantWorkspaceId: hData.assistantWorkspaceId ?? null,
                showMessage,
              });
              syncDocumentTitleBadge(Number(hData.unreadNotificationCount || 0));
            }
          }
        } catch (e) {
          setError(e);
        } finally {
          setLoading(false);
        }
      }, [initView]);

      React.useEffect(() => {
        load();
        const timer = setInterval(load, 20_000);
        return () => clearInterval(timer);
      }, [load]);

      React.useEffect(() => {
        api('bootstrap', { method: 'POST' }).then(() => load()).catch(() => {}); // eslint-disable-line react-hooks/exhaustive-deps
      }, []);

      React.useEffect(() => () => {
        if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      }, []);

      function showMessage(text, tone = 'ok') {
        if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
        setNotice({ text, tone });
        noticeTimerRef.current = setTimeout(() => {
          setNotice(null);
          noticeTimerRef.current = null;
        }, 5000);
      }

      function refresh() {
        setLoading(true);
        load();
      }

      async function refreshAdvisor() {
        setAdvisorPending(true);
        try {
          await api('advisor', { method: 'POST', body: {} });
          await load();
          return true;
        } catch (e) {
          showMessage(`${e.code ?? 'ADVISOR_FAILED'}: ${e.message}`, 'error');
          return false;
        } finally {
          setAdvisorPending(false);
        }
      }

      function ReminderBanner({ t, items, assistantWorkspaceId, showMessage, onChanged }) {
        const [busyId, setBusyId] = React.useState(null);
        const list = Array.isArray(items) ? items : [];
        if (list.length === 0) return null;
        const top = list[0];
        const isBusy = busyId === top.id;

        async function runAction(action) {
          if (isBusy) return;
          setBusyId(top.id);
          try {
            const res = await api('assistant/notifications/action', {
              method: 'POST',
              body: { id: top.id, action, ...(action === 'snooze' ? { snoozeDays: 1 } : {}) },
            });
            if (action === 'snooze' && res?.nextDue) {
              showMessage(t('reminderSnoozedToast').replace('{due}', res.nextDue), 'ok');
            } else if (action === 'complete') {
              showMessage(t('reminderCompletedToast'), 'ok');
            }
            onChanged();
          } catch (e) {
            showMessage(`${e.code ?? 'ACTION_FAILED'}: ${e.message}`, 'error');
          } finally {
            setBusyId(null);
          }
        }

        return h('div', {
          className: 'fleet-reminder-bar',
          'data-testid': 'fleet-reminder-banner',
          'data-kind': top.kind || 'due',
        }, [
          h('div', { key: 'main', className: 'fleet-reminder-bar-main' }, [
            h('span', { key: 'tx', className: 'fleet-reminder-bar-text', title: `${top.title}\n${top.body || ''}` }, [
              top.title,
              top.body ? ` — ${top.body}` : '',
            ]),
            list.length > 1 ? h(Chip, { key: 'cnt', tone: 'warn' }, `+${list.length - 1}`) : null,
          ]),
          h('div', { key: 'acts', className: 'fleet-reminder-bar-actions' }, [
            h(Button, {
              key: 'open',
              small: true,
              primary: true,
              disabled: isBusy,
              testid: 'fleet-reminder-open-btn',
              onClick: () => {
                openNotificationTarget(top, { assistantWorkspaceId, showMessage });
                onChanged();
              },
            }, top.action?.type === 'open_session' ? t('reminderOpenSessionBtn') : t('reminderOpenAssistantBtn')),
            top.kind === 'due' ? h(Button, {
              key: 'snooze',
              small: true,
              disabled: isBusy,
              testid: 'fleet-reminder-snooze-btn',
              onClick: () => runAction('snooze'),
            }, t('reminderSnoozeBtn')) : null,
            top.kind === 'due' && top.action?.entryId ? h(Button, {
              key: 'done',
              small: true,
              disabled: isBusy,
              testid: 'fleet-reminder-complete-btn',
              onClick: () => runAction('complete'),
            }, t('reminderCompleteBtn')) : null,
            h(Button, {
              key: 'dismiss',
              small: true,
              disabled: isBusy,
              testid: 'fleet-reminder-dismiss-btn',
              onClick: () => runAction('dismiss'),
            }, t('reminderDismissBtn')),
          ]),
        ]);
      }

      const projects = home?.projects ?? [];
      const wsCounts = home ? {
        adopted: projects.filter((p) => p.adopted).length,
        total: projects.length,
      } : null;
      const experts = bots.filter((b) => b.kind === 'expert');

      const needOnboard = initView || (status && !status.initialized);
      const showTopTabs = !loading && !needOnboard && !(error && !home);

      let content;
      if (loading) {
        content = h('p', { key: 'l', className: 'fleet-sub', 'data-testid': 'fleet-loading' }, t('loading'));
      } else if (error && !home && !initView) {
        content = h('div', { key: 'err' }, [
          h(Banner, { key: 'b', testid: 'fleet-error' }, `${error.code}: ${error.message}`),
          h(Button, { key: 'r', onClick: refresh }, t('retry')),
        ]);
      } else if (needOnboard) {
        content = h(Onboarding, {
          key: 'ob', t,
          onInitialized: () => { setInitView(false); refresh(); showMessage(t('initDone'), 'ok'); },
        });
      } else if (panelView === 'workspaces') {
        content = h(WorkspacesView, { key: 'ws-view', t, home, onChanged: () => load(), showMessage });
      } else if (panelView === 'bots') {
        content = h(BotCenter, { key: 'bc', t, onChanged: () => load(), showMessage });
      } else if (panelView === 'settings') {
        content = h(SettingsCard, { key: 'sc', t, home, wsCounts, onNavigate: setPanelView, onChanged: () => load(), showMessage });
      } else {
        content = h('div', { key: 'launchpad' }, [
          home && home.initializedConfirmed === false ? h(BootstrapConfirmCard, {
            key: 'init-confirm', t, home, showMessage, onConfirmed: () => load(),
          }) : null,
          h(OmniLauncher, {
            key: 'omni',
            t,
            projects,
            bots,
            experts,
            modelRouting: home?.modelRouting ?? null,
            modelCatalog: home?.modelCatalog ?? null,
            assistant: home?.assistant ?? null,
            assistantWorkspaceId: home?.assistantWorkspaceId ?? null,
            assistantLatestSessionId: home?.assistantLatestSessionId ?? null,
            assistantColdStart: Boolean(home?.assistantColdStart),
            showMessage,
            onLaunched: () => load(),
          }),
          h(ReminderBanner, {
            key: 'reminders',
            t,
            items: home?.bannerNotifications ?? [],
            assistantWorkspaceId: home?.assistantWorkspaceId ?? null,
            showMessage,
            onChanged: () => load(),
          }),
          h(LiveFocusSection, {
            key: 'live',
            t,
            home,
            liveSessionsMap: liveSessionsState?.byId ?? null,
            liveSessionIds: liveSessionsState?.ids ?? null,
            liveStatusMap,
            showMessage,
          }),
          h(ProjectsPanoramaSection, {
            key: 'panorama',
            t,
            projects,
            advisor: home?.advisor ?? null,
            onNavigate: setPanelView,
            onPulseRefreshed: () => load(),
            onRefreshAdvisor: refreshAdvisor,
            advisorPending,
            showMessage,
          }),
        ]);
      }

      return h('main', { 'data-testid': 'fleet-panel', className: 'fleet-page' }, [
        h('div', { key: 'inner', className: 'fleet-inner' }, [
          h('div', { key: 'hd', className: 'fleet-header' }, [
            h('div', { key: 'h-wrap', className: 'fleet-brand' }, [
              h('span', { key: 'ico', className: 'fleet-brand-icon' }, h(FleetIcon, { size: 18, active: true })),
              h('h1', { key: 'h', className: 'fleet-h1' }, t('title')),
            ]),
            h(Button, { key: 'r', small: true, onClick: refresh, testid: 'fleet-refresh' }, t('refresh')),
          ]),

          showTopTabs ? h('nav', { key: 'tabs', className: 'fleet-tabs', 'aria-label': t('title') }, [
            h('button', {
              key: 'home', type: 'button', className: 'fleet-tab',
              'data-active': panelView === 'home' ? 'true' : 'false',
              'data-testid': 'fleet-tab-home',
              onClick: () => setPanelView('home'),
            }, t('tabOverview')),
            h('button', {
              key: 'workspaces', type: 'button', className: 'fleet-tab',
              'data-active': panelView === 'workspaces' ? 'true' : 'false',
              'data-testid': 'fleet-open-workspaces',
              onClick: () => setPanelView('workspaces'),
            }, [
              h('span', { key: 'l' }, t('tabWorkspaces')),
              wsCounts ? h(Chip, { key: 'c', tone: wsCounts.adopted > 0 ? 'active' : 'neutral' }, `${wsCounts.adopted}/${wsCounts.total}`) : null,
            ]),
            h('button', {
              key: 'bots', type: 'button', className: 'fleet-tab',
              'data-active': panelView === 'bots' ? 'true' : 'false',
              'data-testid': 'fleet-open-bots',
              onClick: () => setPanelView('bots'),
            }, [
              h('span', { key: 'l' }, t('tabBots')),
              home?.botCount != null ? h(Chip, { key: 'c' }, String(home.botCount)) : null,
              (home?.pendingConfirmations ?? 0) > 0 ? h(Chip, { key: 'p', tone: 'warn', testid: 'fleet-pending-badge' },
                `${t('pendingBadge')} ${home.pendingConfirmations}`) : null,
            ]),
            h('button', {
              key: 'settings', type: 'button', className: 'fleet-tab',
              'data-active': panelView === 'settings' ? 'true' : 'false',
              'data-testid': 'fleet-open-settings',
              onClick: () => setPanelView('settings'),
            }, t('tabSettings')),
          ]) : null,

          content,
        ]),
        notice ? h('div', { key: 'toast', className: 'fleet-toast', role: 'status' }, [
          h('span', {
            key: 'dot', className: 'fleet-dot',
            style: { background: notice.tone === 'error' ? T.error : notice.tone === 'warn' ? T.warn : T.success },
          }),
          h('span', { key: 'txt', style: { flex: 1 } }, notice.text),
          h('button', {
            key: 'cls', type: 'button', onClick: () => setNotice(null), 'aria-label': t('dismiss'),
            style: { border: 0, background: 'transparent', color: T.toastLabel, cursor: 'pointer', padding: '0 2px', opacity: 0.75 },
          }, '✕'),
        ]) : null,
        h(FloatingNoticeOverlay, { key: 'float-notif', t, showMessage }),
      ]);
    }

    const localeRef = { t: (key) => key };
    const hostRef = { ctx: null };

    function FleetIcon({ size, active }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: active ? 2.2 : 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, [
        h('path', { key: 'p', d: 'M4 5h16M4 12h10M4 19h16' }),
        h('circle', { key: 'c', cx: 18, cy: 12, r: 2.4 }),
        h('circle', { key: 'u', cx: 18, cy: 5, r: 0.6, fill: 'currentColor', stroke: 'none' }),
        h('circle', { key: 'd', cx: 18, cy: 19, r: 0.6, fill: 'currentColor', stroke: 'none' }),
      ]);
    }

    // ---- 会话顶栏工作区标识 + 一键回 Fleet 按钮（conversation.session.header.utilities / conversation.hero.options）----
    function FleetSessionHeaderUtilities({ t, currentSessionId, sessionId, hideWorkspaceBadge = false, useSessions, useSessionStatus }) {
      const tr = typeof t === 'function' ? t : localeRef.t;
      const activeId = currentSessionId ?? sessionId ?? null;
      const liveSessionsState = typeof useSessions === 'function' ? useSessions((s) => s) : null;
      const liveStatusMap = typeof useSessionStatus === 'function' ? useSessionStatus((m) => m) : null;
      const [, setMetaTick] = React.useState(0);

      React.useEffect(() => {
        const listener = () => setMetaTick((n) => n + 1);
        metaListeners.add(listener);
        ensureWorkspaceMetaLoaded().catch(() => {});
        return () => metaListeners.delete(listener);
      }, []);

      // 在原生会话页也保持 20 秒轻量通知轮询，确保切出主控台后依然弹出桌面通知/浮层卡与更新标题角标
      React.useEffect(() => {
        let disposed = false;
        async function pollNotif() {
          if (disposed) return;
          try {
            const res = await api('assistant/notifications');
            if (disposed || !res) return;
            syncBrowserNotifications(res.notifications, {
              browserEnabled: res.settings?.browserEnabled !== false,
              soundEnabled: res.settings?.soundEnabled !== false,
            });
            syncDocumentTitleBadge(Number(res.unreadCount || 0));
          } catch { /* ignore */ }
        }
        pollNotif();
        const timer = setInterval(pollNotif, 20_000);
        return () => { disposed = true; clearInterval(timer); };
      }, []);

      const activeMeta = activeId ? liveSessionsState?.byId?.[activeId] : null;
      const cwdNorm = normalizePath(activeMeta?.cwd ?? '');
      const cached = cwdNorm ? workspaceMetaCache.get(cwdNorm) : null;
      const wsLabel = cached
        ? (cached.isAssistant ? tr('headerAssistantLabel') : (cached.isSandbox ? tr('headerSandboxLabel') : (cached.isMain ? tr('headerMainLabel') : cached.title)))
        : (activeMeta?.cwd ? baseNameOfPathClient(activeMeta.cwd) : '');

      const attentionCount = React.useMemo(() => {
        if (!liveStatusMap || typeof liveStatusMap.forEach !== 'function') return 0;
        const byId = liveSessionsState?.byId ?? {};
        const idSet = Array.isArray(liveSessionsState?.ids) && liveSessionsState.ids.length > 0
          ? new Set(liveSessionsState.ids)
          : null;
        let count = 0;
        liveStatusMap.forEach((st, sid) => {
          if (!st || sid === activeId) return;
          const meta = byId[sid];
          if (meta?.blank) return;
          if (isSubagentLiveSession(sid, meta, idSet)) return;
          const mCwd = normalizePath(meta?.cwd ?? '');
          const mCached = mCwd ? workspaceMetaCache.get(mCwd) : null;
          if (mCached?.isMain) return;
          if (typeof meta?.title === 'string' && meta.title.startsWith('[fleet-internal]')) return;
          if (st.pendingInteraction || st.completionUnread) count += 1;
        });
        return count;
      }, [liveSessionsState, liveStatusMap, activeId]);

      return h('div', { className: 'fleet-header-utils', 'data-testid': 'fleet-session-header' }, [
        h(FloatingNoticeOverlay, { key: 'float-notif', t: tr, showMessage: null }),
        ((!hideWorkspaceBadge || cached?.isAssistant) && wsLabel) ? h('span', {
          key: 'ws',
          className: `fleet-header-ws-badge${cached?.isSandbox ? ' fleet-header-ws-sandbox' : ''}`,
          style: cached?.isAssistant ? { borderColor: T.borderSelected, background: T.brandSoft, color: T.brand } : undefined,
          'data-testid': 'fleet-header-workspace',
          title: activeMeta?.cwd || wsLabel,
        }, cached?.isAssistant ? `🧭 ${wsLabel}` : (cached?.isSandbox ? `🧪 ${wsLabel}` : (cached?.isMain ? `🏠 ${wsLabel}` : `📁 ${wsLabel}`))) : null,
        h('button', {
          key: 'home',
          type: 'button',
          className: 'fleet-header-home-btn',
          'data-testid': 'fleet-header-home',
          title: tr('headerHomeTitle'),
          onClick: openFleetHome,
        }, [
          h('span', { key: 'lbl' }, tr('dockHomeBtn')),
          attentionCount > 0 ? h('span', { key: 'cnt', className: 'fleet-header-attn' }, String(attentionCount)) : null,
        ]),
      ]);
    }

    // ---- 无感跳转桥与 6 秒智能路由落地提示条（conversation.input.dock，常态返回 null）----
    function FleetSessionBridgeDock({ t, currentSessionId, sessionId, useSessions }) {
      const tr = typeof t === 'function' ? t : localeRef.t;
      const activeId = currentSessionId ?? sessionId ?? null;
      const liveSessionsState = typeof useSessions === 'function' ? useSessions((s) => s) : null;

      const [pendingJump, setPendingJump] = React.useState(null);
      const [routedTick, setRoutedTick] = React.useState(0);

      React.useEffect(() => {
        const listener = () => setRoutedTick((n) => n + 1);
        routedJumpListeners.add(listener);
        ensureWorkspaceMetaLoaded().catch(() => {});
        return () => routedJumpListeners.delete(listener);
      }, []);

      React.useEffect(() => {
        api('router').then((r) => {
          if (r) syncWorkspaceMetaCache(null, r);
        }).catch(() => {});
      }, []);

      const activeMeta = activeId ? liveSessionsState?.byId?.[activeId] : null;

      // 任意活跃会话调用 fleet_jump 工具时，自动跳转并保留单枚兜底按钮
      React.useEffect(() => {
        setPendingJump(null);
        if (!activeId) return undefined;
        let disposed = false;
        async function pollJump() {
          if (disposed || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
          try {
            const res = await api(`jump-poll?sessionId=${encodeURIComponent(activeId)}`);
            const jump = res?.jump ?? null;
            if (!disposed && jump) {
              setPendingJump(jump);
              recordRoutedJump({
                sessionId: jump.sessionId ?? null,
                workspaceId: jump.workspaceId ?? null,
                workspaceName: jump.workspaceName ?? '',
                isSandbox: Boolean(jump.isSandbox),
                isAssistant: Boolean(jump.isAssistant),
                mode: jump.mode ?? 'session',
                matchReason: jump.matchReason ?? (jump.isAssistant ? 'assistant' : (jump.isSandbox ? 'sandbox' : 'name')),
              });
              if (jump.mode === 'blank' && jump.workspaceId) {
                navigateToWorkspaceBlank(jump.workspaceId, jump.draftPrompt ?? '', null, blankModelHintFromResult(jump));
              } else if (jump.mode === 'session' && jump.sessionId) {
                navigateToSession(jump.sessionId, {
                  workspaceId: jump.workspaceId,
                  workspaceName: jump.workspaceName,
                  title: jump.title,
                });
              }
            }
          } catch { /* 静默 */ }
        }
        pollJump();
        const timer = setInterval(pollJump, 3000);
        return () => { disposed = true; clearInterval(timer); };
      }, [activeId]);

      const activeCwdNorm = normalizePath(activeMeta?.cwd ?? '');
      const activeWsMeta = activeCwdNorm ? workspaceMetaCache.get(activeCwdNorm) : null;
      const showRoutedBanner = Boolean(
        routedTick >= 0 && lastRoutedJump && activeId && (
          (lastRoutedJump.sessionId && lastRoutedJump.sessionId === activeId)
          || (lastRoutedJump.mode === 'blank' && (
            (lastRoutedJump.isSandbox && activeWsMeta?.isSandbox)
            || (lastRoutedJump.workspaceId && activeWsMeta?.id === lastRoutedJump.workspaceId)
          ))
        ),
      );

      if (!showRoutedBanner && !pendingJump) {
        return null;
      }

      if (showRoutedBanner) {
        const wsName = lastRoutedJump.isAssistant
          ? tr('headerAssistantLabel')
          : (lastRoutedJump.isSandbox ? tr('headerSandboxLabel') : (lastRoutedJump.workspaceName || activeWsMeta?.title || 'Workspace'));
        const msg = lastRoutedJump.isAssistant
          ? tr('landingRoutedAssistant')
          : (lastRoutedJump.isSandbox
            ? tr('landingRoutedSandbox')
            : tr('landingRoutedWorkspace').replace('{name}', wsName));
        return h('div', {
          className: `fleet-landing-banner${lastRoutedJump.isSandbox ? ' fleet-landing-banner-sandbox' : ''}`,
          'data-testid': 'fleet-route-landing-banner',
        }, [
          h('span', { key: 'msg' }, msg),
          h('div', { key: 'acts', className: 'fleet-row', style: { gap: 4 } }, [
            h(Button, { key: 'home', small: true, ghost: true, onClick: () => { clearRoutedJump(); openFleetHome(); } }, tr('landingBackFleetBtn')),
            h(Button, { key: 'cls', small: true, ghost: true, onClick: clearRoutedJump }, '✕'),
          ]),
        ]);
      }

      return h('div', { className: 'fleet-landing-banner', 'data-testid': 'fleet-waiting-dock' }, [
        h('span', { key: 'msg' }, `${tr('dockJumpedHint')} ${pendingJump.workspaceName}`),
        h('div', { key: 'acts', className: 'fleet-row', style: { gap: 4 } }, [
          h('button', {
            key: 'jump-last',
            type: 'button',
            className: 'fleet-btn fleet-btn-sm',
            'data-testid': 'fleet-dock-jump-target',
            onClick: () => {
              if (pendingJump.mode === 'blank') {
                navigateToWorkspaceBlank(pendingJump.workspaceId, pendingJump.draftPrompt ?? '', null, blankModelHintFromResult(pendingJump));
              } else if (pendingJump.sessionId) {
                navigateToSession(pendingJump.sessionId, { workspaceId: pendingJump.workspaceId, workspaceName: pendingJump.workspaceName, title: pendingJump.title });
              }
            },
          }, `${tr('dockJumpTargetBtn')} (${pendingJump.workspaceName})`),
          h(Button, { key: 'cls', small: true, ghost: true, onClick: () => setPendingJump(null) }, '✕'),
        ]),
      ]);
    }

    // ---- 语言包（与 locale/*.json 导出保持同键同值）----
    const localeDictionaries = {
      en: {
        meta: { title: 'Superagent Fleet', description: 'Add a personal assistant, smart routing, and cross-tool memory to DeepSeek Harness — one entry point for all your AI work.' },
        panelLabel: 'Fleet',
        title: 'Superagent Fleet',
        loading: 'Loading…',
        retry: 'Retry',
        refresh: 'Refresh',
        back: 'Back',
        cancel: 'Cancel',
        dismiss: 'Dismiss',
        workspace: 'Workspace',
        updated: 'Updated',
        tabOverview: 'Launchpad',
        tabWorkspaces: 'Workspaces',
        tabBots: 'Bots',
        tabSettings: 'Settings',
        launcherTitle: 'Where to next?',
        launcherHint: 'Say what you want to do, or tap a workspace pill for zero-latency jump.',
        launcherPlaceholder: 'Describe what to do, or pick a workspace below… (Enter to launch)',
        launcherSmartRoute: '⚡ Smart Route',
        launcherSandbox: '🧪 Sandbox',
        launcherExpertLabel: '+ @Bot',
        launcherExpertNone: 'No Bot',
        launcherSubmit: 'Launch →',
        launcherSubmitTarget: 'Send to {name} →',
        launcherOpenTarget: 'Open {name} →',
        launcherSubmitSandbox: 'Send to Sandbox →',
        launcherOpenSandbox: 'Open Sandbox →',
        launcherLaunching: 'Launching…',
        launcherDraft: 'Edit in workspace ↗',
        launcherQuickSandbox: 'Sandbox now',
        launcherQuickAssistant: 'Assistant now',
        launcherCandidatesTitle: 'Multiple workspaces match — pick where to go:',
        routeLockedSandbox: '🧪 Target locked: Shared Sandbox',
        routeLockedWorkspace: '📁 Target locked: {name}',
        routeUnlockBtn: 'Reset',
        routePreviewPureNav: '⚡ Will open blank chat in: {name}',
        routePreviewByName: '⚡ Will send to: {name} (matched workspace name)',
        routePreviewThinking: '🤔 Routing…',
        routePreviewByLlm: '⚡ Will send to: {name} ({reason})',
        routePreviewUnavailable: '⚠️ Router model unavailable — pick a workspace pill above',
        routePreviewSmartReady: '⚡ Smart-routes on send (non-project tasks go to Personal Assistant)',
        routePreviewDegradedTag: 'Fallback',
        tierFast: '⚡ Fast',
        tierStandard: '● Standard',
        tierDeep: '🧠 Deep',
        tierDefault: '○ Default',
        tierAutoFollow: 'Follow router',
        settingsRoutingSection: 'Smart Routing & Models',
        routingEnabledLabel: 'Enable LLM smart router',
        routingEnabledHint: 'Pre-warms routing ~750ms after typing stops once text reaches threshold; non-project tasks route smoothly to Personal Assistant.',
        routingLlmUnavailableHint: 'Host LLM service is unavailable; falls back to workspace name matching.',
        routingTierUseDefault: 'Use DSH default model',
        routingRouterModelLabel: 'Router model',
        routingRouterModelHint: 'Used only to decide target workspace; leave default to reuse DSH\'s default model, or pick a fast model (7B+ or lightweight MoE recommended if you have >5 projects).',
        routingEffectiveModel: 'Effective model',
        routingLastErrorNote: 'Last router error: {err}',
        routingMinCharsLabel: 'Pre-warm threshold (chars)',
        routingMinCharsHint: 'Pre-warms router ~750ms after typing stops once text reaches this length; pressing Enter always routes.',
        routingTieringEnabledLabel: 'Auto-select model profile by task',
        routingTieringEnabledHint: 'Router picks the best matching profile for each task. Applied per new session only; never changes DSH default.',
        routingTierFastLabel: '⚡ Fast tier',
        routingTierFastHint: 'For quick Q&A, lookups, simple summaries, and small edits.',
        routingTierStandardLabel: '● Standard tier',
        routingTierStandardHint: 'For daily writing, drafting, regular coding, and bug fixes (blank = DSH default).',
        routingTierDeepLabel: '🧠 Deep tier',
        routingTierDeepHint: 'For deep research, complex specs, architecture design, and refactors.',
        routingAdvancedToggle: 'Advanced routing preferences',
        routingAdvancedCount: '{count} configured',
        routingRulesLabel: 'Routing preference rules (one per line)',
        routingRulesHint: 'Included in the router prompt (up to 20 rules).',
        routingRulesPlaceholder: 'e.g. Ideas / research / brainstorming → my-deep-research',
        routingWorkspaceTiersLabel: 'Pinned workspace tiers',
        routingWorkspaceTiersHint: 'Overrides the router-suggested tier when launching into a specific workspace.',
        routingWorkspacesManageHint: 'Workspace profiles, aliases, topics, and pinned model policies are managed in the Workspaces tab.',
        routingGoWorkspacesBtn: 'Configure in Workspaces →',
        routingTestBtn: 'Test router model',
        routingTestInputPlaceholder: 'Optional: custom test sentence…',
        routingTesting: 'Testing…',
        routingTestOk: 'Router OK ({ms}ms) → {target} · {tier}',
        routingTestOkNoTier: 'Router OK ({ms}ms) → {target}',
        routingTestFail: 'Router failed: {err}',
        routePreviewOverrideHint: 'Pick a pill above to override',
        routePreviewCandidates: '⚡ Multiple matches — pick one:',
        routePreviewSandbox: '🧪 No project matched — will send to: Shared Sandbox',
        liveSectionTitle: 'Sessions & Activity',
        liveWaitingBadge: 'Needs you',
        liveUnreadBadge: 'Just finished',
        liveRunningBadge: 'Running',
        liveIdleBadge: 'Recent',
        liveCompletedBadge: 'Done',
        liveRecentSubheading: 'Recently completed',
        liveShowMore: 'Show all ({count})',
        liveShowLess: 'Show fewer',
        liveResumeBtn: 'Open →',
        liveViewBtn: 'View →',
        advisorSectionTitle: 'Next-Step Suggestions',
        advisorRefreshBtn: '✨ AI Briefing',
        advisorViewLastBtn: 'Last briefing',
        advisorPanelTitle: '✨ AI Cross-Project Briefing',
        advisorCollapseBtn: 'Collapse',
        advisorRefreshing: 'Analyzing…',
        advisorEmpty: 'All clear! No pending questions, uncommitted changes, or NOW.md todos.',
        advisorSourceLlm: 'AI Briefing',
        advisorSourceDet: 'Live Digest',
        advisorLaunchBtn: 'Go →',
        advisorDraftBtn: 'Open draft ↗',
        advisorPriorityHigh: 'Urgent',
        advisorPriorityMedium: 'Check',
        advisorPriorityNormal: 'Todo',
        panoramaSectionTitle: 'Workspace Memory Panorama',
        panoramaEmpty: 'No adopted workspaces yet — adopt projects in Workspaces to see their NOW.md & pulse here.',
        panoramaEmptyAction: 'Manage workspaces →',
        panoramaNoNow: 'No .memory/NOW.md yet — ready for a fresh chat or enable memory.',
        panoramaContinueBtn: 'Resume latest',
        panoramaNewChatBtn: 'New chat →',
        panoramaDirtyHint: 'Click to open workspace with a git check draft',
        panoramaDraftHint: 'Open draft ↗',
        dockHomeBtn: '🏠 Fleet',
        dockBadgeWaiting: 'Needs you',
        dockBadgeUnread: 'Done',
        dockBadgeRunning: 'Running',
        dockRemoveRecent: 'Hide from quick bar',
        dockJumpedHint: 'Session ready:',
        dockJumpTargetBtn: 'Open session →',
        headerSandboxLabel: 'Legacy Sandbox',
        headerSandboxBadge: '🧪 Legacy Sandbox',
        headerMainLabel: 'Fleet Home',
        headerHomeTitle: 'Back to Fleet Launchpad',
        landingRoutedSandbox: '🧪 Legacy sandbox session',
        landingRoutedWorkspace: '⚡ Smart-routed to workspace: {name}',
        landingBackFleetBtn: 'Switch in Fleet',
        onboardTitle: 'Set up the Fleet home directory',
        onboardIntro: 'Confirm the Fleet control workspace path. Initialization never alters any project repository.',
        controlRoot: 'Control directory',
        defaultRoot: 'default ~/superagent-fleet (configurable via plugin config controlRoot)',
        rootLabel: 'Control directory path',
        rootPlaceholder: 'leave empty to use the default; must be an absolute path',
        initButton: 'Initialize',
        initDone: 'Control directory initialized.',
        workspacesDesc: 'Adopting is non-intrusive: it enables smart routing, pulse checks, and a routing profile extracted from README. Enable .memory/ per project only when needed.',
        wsNone: 'No DSH workspaces discovered.',
        wsFilterAll: 'All',
        wsFilterAdopted: 'Adopted',
        wsFilterUnadopted: 'Not adopted',
        wsSearchPlaceholder: 'Filter workspaces by name or path…',
        wsFilterEmpty: 'No workspaces match the current filter.',
        wsSelectAllUnadopted: 'Select all unadopted',
        wsSelectedCount: '{count} selected',
        wsBatchAdopt: 'Adopt selected ({count})',
        wsClearSelection: 'Clear',
        wsSystemCountNote: '{count} internal Fleet directories (home / assistant) hidden',
        sourceDsh: 'DSH workspace',
        sourceLegacy: 'Legacy',
        adoptedChip: 'Adopted',
        notAdoptedChip: 'Not adopted',
        memEnabledChip: 'Memory: On',
        memEnabledCountChip: 'Memory: {count} docs',
        memDisabledChip: 'Memory: Off',
        memEnableBtn: 'Enable memory',
        memManageBtn: 'Memory setup',
        wsProfilePrefix: 'Profile',
        wsAliasesPrefix: 'Aliases',
        wsTopicsPrefix: 'Topics',
        wsSessions: 'Sessions',
        wsOpenChatBtn: 'New chat',
        wsRoutingBtn: 'Routing',
        wsRoutingTitle: 'Workspace Routing — {name}',
        wsRoutingProfileLabel: 'Routing profile (one-line summary)',
        wsRoutingProfilePlaceholder: 'e.g. Multi-workspace launcher plugin and UI',
        wsRoutingAliasesLabel: 'Aliases / short names (comma-separated)',
        wsRoutingAliasesPlaceholder: 'e.g. fleet, plugin',
        wsRoutingAliasesHint: 'Pure nav like "open fleet" jumps in 0ms; also passed to the AI router.',
        wsRoutingTopicsLabel: 'Topics / domain keywords (comma-separated)',
        wsRoutingTopicsPlaceholder: 'e.g. ideas, research, architecture',
        wsRoutingTopicsHint: 'Helps the AI router match domain requests to this workspace.',
        wsRoutingTierLabel: 'Pinned model tier',
        wsRoutingSave: 'Save',
        wsRoutingSaved: 'Workspace routing saved.',
        adopt: 'Adopt',
        unadopt: 'Unadopt',
        adoptDone: 'Workspace adopted (no repo files modified).',
        adoptDoneWithProfile: 'Workspace adopted (no repo files modified) · Profile: {profile}',
        unadoptDone: 'Adoption cancelled.',
        memInitTitle: 'Enable .memory/ workspace memory',
        memInitDesc: 'Creates .memory/PROTOCOL.md as the activation marker and protocol. No empty placeholder docs are created.',
        memInitExistingDocs: 'Detected {count} existing .memory/ doc(s) — preserved intact.',
        memInitAgentsBackupNote: 'Existing AGENTS.md will be backed up to Fleet control backups/ before appending the 2-line pointer (no .bak file in your repo).',
        memInitAgentsSection: 'AGENTS.md entry',
        memInitAgentsPointer: '(Recommended) Append a 2-line pointer to AGENTS.md (creates minimal entry if missing)',
        memInitAgentsNone: 'Do not touch AGENTS.md (rely on .memory/ marker and global Skill/Hook)',
        memInitContentSection: 'Initial content',
        memInitContentEmpty: 'Enable marker only (zero tokens; docs created lazily as you work)',
        memInitContentScan: 'Enable and scan project now (launches a clean read-only onboarding chat)',
        memInitSkillTip: 'Tip: install skills/superagent-fleet-memory globally so Antigravity, Claude Code, Codex, Cursor, and WorkBuddy behave identically whenever .memory/ is present.',
        memInitConfirmBtn: 'Enable .memory/',
        memInitRunning: 'Enabling…',
        memInitDone: '.memory/ workspace memory enabled.',
        memInitDoneWithScan: '.memory/ enabled and initial scan session launched.',
        botProfileEmpty: 'No routing profile yet — refresh from README or edit manually.',
        botProfilePlaceholder: 'One-line project role & keywords for smart routing…',
        botProfileEditBtn: 'Edit profile',
        botProfileRefreshBtn: 'Refresh from README',
        botProfileHint: 'Smart routing uses this profile; refresh after updating README.',
        botProfileSaved: 'Routing profile updated.',
        botProfileRefreshed: 'Routing profile refreshed from project README.',
        botProfileNoMatch: 'No README or package.json summary found; you can edit the profile manually.',
        adoptScanning: 'Scanning {count} workspace(s)…',
        adoptScanFailed: 'Scan failed',
        adoptBatchDone: 'Adopted {count} workspace(s).',
        adoptBatchPartial: 'Adopted {ok}, failed {fail}.',
        adoptCancelBtn: 'Cancel',
        projectBotLabel: 'Project bot',
        expertBotLabel: 'Expert bot',
        botNoneNew: 'No Fleet bots yet.',
        botFilterAll: 'All',
        botFilterProject: 'Project',
        botFilterExpert: 'Expert',
        botSearchPlaceholder: 'Search bots by name or role…',
        botCreateOpen: 'New expert bot',
        botCreateTitle: 'Create expert bot',
        botCreateName: 'Bot name',
        botCreateNamePlaceholder: 'e.g. Deploy Helper, SQL Reviewer',
        botCreateDesc: 'Description',
        botCreateDescPlaceholder: 'One-line summary of its specialty',
        botCreateInstructions: 'Instructions (optional, Markdown)',
        botCreateInstructionsPlaceholder: 'Optional workflow, guidelines, or checklist…',
        botCreateSubmit: 'Create bot',
        botCreateSuccess: 'Expert bot created: @{id}',
        memoryLabel: 'Memory',
        memoryHide: 'Hide memory',
        memoryCount: 'Entries',
        memoryEmpty: 'No memory entries yet.',
        memoryAddPlaceholder: 'One memory entry, e.g. "use pnpm in this repo"',
        memoryAddButton: 'Add',
        memoryAdded: 'Memory entry added.',
        memoryRevoked: 'Memory entry revoked.',
        memoryRevokedChip: 'revoked',
        memoryDeleted: 'Memory entry deleted.',
        revokeMemory: 'Revoke',
        deleteMemory: 'Delete',
        restoreMemory: 'Restore',
        memoryRestored: 'Memory entry restored.',
        editMemory: 'Edit',
        saveMemory: 'Save',
        memoryUpdated: 'Memory entry updated.',
        memFilterAll: 'All',
        showInactiveMemories: 'Show revoked/superseded',
        memScopeShared: 'shared',
        memScopePrivate: 'private',
        memWorkspaceReadonlyNote: 'Project directory memory (.memory/ + AGENTS.md).',
        memExpertLayeredNote: 'Knowledge directory memory (AGENTS.md + topic docs + archive/).',
        settingsIgnored: 'Ignored workspace paths',
        settingsIgnoredHint: 'Paths excluded from discovery and pulse checks (comma or newline separated)',
        settingsWorkspaceSummaryTitle: 'Workspace adoption',
        settingsWorkspaceSummaryText: '{adopted} of {total} workspaces adopted',
        settingsWorkspaceManage: 'Manage',
        settingsPathsSection: 'Main workspace & paths',
        settingsEditPaths: 'Edit paths',
        settingsEditPathsTitle: 'Update storage paths',
        settingsPathsUpdated: 'Paths updated.',
        settingsPrefsSection: 'Workflow preferences',
        settingsSecuritySection: 'Security & filters',
        pulseRefreshButton: 'Refresh pulse',
        pulseDirty: 'uncommitted',
        pulseClean: 'clean',
        pulseActiveSessions: 'active sessions',
        pulseLastCommit: 'Last commit',
        settingDefaultHomeScreen: 'Open Fleet Launchpad on startup',
        settingDefaultHomeScreenHint: 'Automatically show the Fleet Launchpad when opening DSH; always reachable from the sidebar or session header.',
        settingSensitivePaths: 'Sensitive paths',
        settingSensitivePathsHint: 'Paths that should trigger confirmation before modification (comma or newline separated)',
        settingSaveButton: 'Save settings',
        settingSaved: 'Settings saved.',
        openSessionUnavailable: 'Cannot open the session here; open the workspace in the sidebar.',
        routerSessionLabel: 'Main workspace path',
        routerSessionCount: 'Sessions in main workspace',
        agentsDocState: 'Behavior rules (AGENTS.md)',
        agentsDocCurrent: 'Up to date',
        agentsDocOutdated: 'Custom / older version (kept intact)',
        agentsDocMissing: 'Not written yet (created on first open)',
        openRouterSessionBtn: 'Open main workspace chat',
        initConfirmTitle: 'Confirm initialization paths',
        initConfirmDesc: 'Confirm the Fleet control workspace and global memory / personal assistant paths before initializing.',
        initControlRootLabel: 'Fleet control workspace',
        initGlobalMemoryLabel: 'Global memory / knowledge base path',
        assistantWorkspacePathLabel: 'Personal assistant workspace',
        initConfirmBtn: 'Confirm & initialize',
        initConfirmDone: 'Initialization paths confirmed.',
        atSectionBots: 'Fleet Bot',
        atCategoryExperts: '专家 Bot',
        atCategoryProjects: '项目 Bot',
        atCategoryExpertsDesc: '{n} 位跨项目专家 · 点击或按 Tab 展开',
        atCategoryProjectsDesc: '{n} 个工作区接口人 · 点击或按 Tab 展开',
        atCategoryExperts: 'Expert Bots',
        atCategoryProjects: 'Project Bots',
        atCategoryExpertsDesc: '{n} cross-project experts · click or Tab to open',
        atCategoryProjectsDesc: '{n} workspace proxies · click or Tab to open',
        memKind_rule: 'Rules',
        memKind_profile: 'Profile',
        memKind_experience: 'Experience',
        memKind_belief: 'Beliefs',
        memMode_evidence: 'evidence',
        memMode_inference: 'inference',
        memSrc_user: 'user',
        memSrc_task: 'task',
        memSrc_handoff: 'handoff',
        memSrc_dream: 'dream',
        memSrc_legacy: 'migrated',
        memSrc_agent: 'agent',
        memSrc_workspace: 'workspace',
        memDormantChip: 'dormant',
        memSupersededChip: 'superseded',
        memConflictChip: 'conflict',
        patchSection: 'Proposals awaiting confirmation',
        patchApply: 'Confirm',
        patchReject: 'Reject',
        patchApplied: 'Proposal applied.',
        patchRejected: 'Proposal rejected.',
        patchSrc_task: 'task summary',
        patchSrc_dream: 'dream',
        patchSrc_user: 'taught',
        patchAction_add: 'Add',
        patchAction_demote: 'Lower importance',
        patchAction_dormant: 'Mark dormant',
        patchAction_delete: 'Delete',
        patchAction_conflict: 'Mark conflict',
        dreamButton: 'Tidy memory',
        dreamDone: 'Memory tidied.',
        chatButton: 'Chat with it',
        openProjectChatButton: 'Open project chat',
        chatUnsupported: 'Workspace not found for this project bot.',
        botProposalSection: 'Bot creation proposals',
        botProposalConfirm: 'Confirm & create',
        botProposalApplied: 'Bot created.',
        botProposalRejected: 'Proposal rejected.',
        conflictPairLabel: 'Conflicts with',
        pendingBadge: 'Confirmations',
        proposalExpired: 'Expired (>7d)',
        timeJustNow: 'just now',
        timeMinutesAgo: '{n}m ago',
        timeHoursAgo: '{n}h ago',
        templateProjectChip: 'Project directory',
        templateKnowledgeChip: 'Knowledge directory',
        memCopyPath: 'Copy path',
        memPathCopied: 'Directory path copied.',
        memOpenInSessionSidebar: 'Open chat (view/edit in sidebar)',
        memQuickPeekHint: 'Quick peek · edit or view full Markdown inside Bot chat sidebar',
        memArchivesHeader: 'Archive / Discussion episodes ({count})',
        memArchivesExpand: 'Browse archive',
        memArchiveEmptyHint: 'No archived docs or episodes yet; retired docs move here automatically.',
        memLegacyDrawerTitle: 'Legacy entries ({count})',
        confirm: 'Confirm',
        deleteBtn: 'Delete',
        modelPickerTitle: 'Select model',
        modelPickerSearchPlaceholder: 'Search provider or model name…',
        modelPickerClearBtn: 'Clear / use default',
        modelPickerEffortLabel: 'Reasoning effort',
        modelPickerEffortDefault: 'Default',
        modelPickerEffortsUnit: 'efforts',
        modelPickerNoCatalog: 'No model catalog available from DSH host.',
        modelPickerNoMatch: 'No matching models found.',
        modelPickerPlaceholder: 'Choose a model…',
        defaultModelLabel: 'Fleet fallback default model',
        defaultModelHint: 'Used whenever no specific profile matches; prevents inheriting DSH\'s last used model.',
        defaultModelLockedBadge: 'Locked default',
        defaultModelDshBadge: 'Follows DSH',
        defaultModelModeProfile: 'Profile',
        defaultModelModeSpecific: 'Specific model',
        defaultModelModeDsh: 'DSH default',
        defaultModelDshWarnHasProfiles: 'Currently follows DSH\'s last used model. Click "Set default" on any profile card below to lock a predictable default.',
        defaultModelDshWarnEmpty: 'Currently follows DSH\'s last used model. Bind a model to any profile below or pick a specific model here to lock it.',
        defaultModelLockedToast: 'Fleet fallback default model updated.',
        routingPriorityLabel: 'New chat model order: ',
        routingPriorityChain: 'Home override › Assistant / project setting › Auto profile › Default fallback',
        routingTieringShortLabel: 'Auto pick',
        routingTestPassBadge: 'Matched',
        routingTestFailBadge: 'Fallback',
        routingTestReasonLabel: 'Reason',
        profileGalleryTitle: 'Model Profiles',
        profileGalleryCount: '{active} / {total} active',
        profileGalleryEmpty: 'No model profiles yet. Click "+ Add profile" to create one from templates.',
        profileAddBtn: '+ Add profile',
        profileDefaultBadge: '📌 Default fallback',
        profileReadyBadge: 'Active',
        profileUnboundTag: 'Unbound',
        profileClickBindModel: 'Click to bind a model…',
        profileQuickSwapHint: 'Click to quickly swap model or reasoning effort',
        profileQuickSwapTitle: 'Select model for "{name}"',
        profileNoDescHint: 'No scenario description yet — click Edit to guide the router.',
        profileSetDefaultBtn: 'Set default',
        profileEditBtn: 'Edit',
        profileSavedToast: 'Model profile saved.',
        profileDeletedToast: 'Model profile deleted.',
        profileModalAddTitle: 'Add model profile',
        profileModalEditTitle: 'Edit profile: {name}',
        profileModalSaveBtn: 'Save profile',
        profileTplSectionTitle: 'Quick-fill templates',
        profileTplExpandBtn: 'Browse templates',
        profileTplAddedBadge: 'Added',
        profileIconLabel: 'Icon',
        profileNameLabel: 'Profile name',
        profileNamePlaceholder: 'e.g. Daily Coding, Deep Architecture, Writing',
        profileModelLabel: 'Bound model & reasoning effort',
        profileModelUnboundPlaceholder: 'Click to choose a model (optional — leave blank to keep inactive)',
        profileModelPickerTitle: 'Bind model to profile',
        profileModelUnbindBtn: 'Unbind model',
        profileWhenToUseLabel: 'When should the router pick this profile?',
        profileWhenToUsePlaceholder: 'Describe tasks, complexity, or strengths in one sentence…',
        profileWhenToUseHint: 'Fed directly into the router prompt so it accurately matches your tasks.',
        profileSetAsDefaultCheck: 'Set as Fleet fallback default model',
        profileTplGroupCore: 'Core presets',
        profileTplGroupEng: 'Engineering & Dev',
        profileTplGroupContent: 'Content & Research',
        profileTplGroupSpec: 'Specialized & Compliance',
        profileTplQuickName: 'Quick & Light',
        profileTplQuickDesc: 'Quick Q&A, lookups, simple translation, explaining concepts, shell commands, or tiny edits',
        profileTplStandardName: 'Daily Driver',
        profileTplStandardDesc: 'Regular coding, bug fixes, writing tests, updating docs, and everyday tasks',
        profileTplDeepName: 'Deep Reasoning',
        profileTplDeepDesc: 'Complex architecture design, root-cause debugging, multi-file refactors, and rigorous reviews',
        profileTplWritingName: 'Writing & Research',
        profileTplWritingDesc: 'Long document synthesis, proposals, blog posts, copywriting, and multi-source research',
        profileTplFrontendName: 'Frontend & Visual',
        profileTplFrontendDesc: 'UI layout, CSS animations, interactive polish, design mockup matching, and visual review',
        profileTplReviewName: 'Code Review',
        profileTplReviewDesc: 'PR reviews, edge-case auditing, security checks, and concurrency or performance inspection',
        profileTplDevopsName: 'DevOps & Infra',
        profileTplDevopsDesc: 'Shell/Docker/K8s scripts, CI/CD pipelines, server log diagnostics, and environment setup',
        profileTplDataName: 'Data & SQL',
        profileTplDataDesc: 'SQL query writing and tuning, data cleaning scripts, metrics analysis, and experiment evaluation',
        profileTplLongCtxName: 'Long Context',
        profileTplLongCtxDesc: 'Full-repo code reading, hundred-page PDFs, massive logs, and cross-module synthesis',
        profileTplTranslateName: 'Precision Translate',
        profileTplTranslateDesc: 'Bilingual technical translation, localization polishing, and terminology consistency checks',
        profileTplBrainstormName: 'Product & Ideation',
        profileTplBrainstormDesc: 'Product spec breakdown, naming and copy brainstorming, UX prototypes, and user-centric critique',
        profileTplVisionName: 'Multimodal Vision',
        profileTplVisionDesc: 'Error screenshot diagnosis, architecture diagram reading, UI mockups, and chart/OCR extraction',
        profileTplPrivacyName: 'Local & Private',
        profileTplPrivacyDesc: 'Sensitive configs, internal documents, or private data restricted to local/compliant models',
        profileTplEconomyName: 'Ultra Economy',
        profileTplEconomyDesc: 'Batch formatting, boilerplate conversion, and cost-sensitive routine errands',
        wsRoutingModelPolicyLabel: 'Default model policy',
        wsRoutingModelAuto: 'Follow smart router',
        wsRoutingModelProfile: 'Pin profile',
        wsRoutingModelSpecific: 'Pin model',
        wsRoutingSelectProfilePlaceholder: 'Choose a model profile…',
        launcherModelWsFixed: 'Pinned',
        launcherModelFleetDefault: 'Default',
        launcherModelDshDefault: 'DSH',
        launcherModelAutoSmart: '✨ Smart auto-select',
        launcherModelAutoDefault: '📌 Use Fleet default',
        launcherModelPickAny: '🔍 Pick any model…',
        launcherModelPickAnyTitle: 'Pick model for this launch',
        launcherModelResetAuto: 'Reset to auto',
        launcherAssistant: '🧭 Assistant',
        launcherSubmitAssistant: 'Ask Assistant →',
        launcherOpenAssistant: 'Open Assistant →',
        launcherResumeAssistant: 'Continue Assistant →',
        launcherBootstrapAssistant: 'Setup Assistant →',
        routeLockedAssistant: '🧭 Target locked: Personal Assistant',
        routePreviewAssistant: '🧭 Cross-project planning/review — will send to: Personal Assistant',
        routePreviewAssistantDefault: '🧭 No specific project matched — will send to: Personal Assistant',
        headerAssistantLabel: 'Personal Assistant',
        headerAssistantBadge: '🧭 Assistant',
        landingRoutedAssistant: '🧭 Routed to Personal Assistant',
        assistantQuickBtn: '🧭 Ask Assistant',
        assistantBootstrapBtn: '🧭 Setup Profile',
        assistantQuickReviewPrompt: 'Please review my adopted projects (latest progress, recent commits, active chats) along with my current priorities and give me the top 1-3 things to focus on next.',
        assistantBootstrapDraftPrompt: 'Please scan my projects and recent chats from the past 30 days, then draft my profile, current priorities (including things to defer), and working principles/habits to watch out for — confirm with me before saving.',
        liveFailedBadge: 'Run failed',
        assistantModelLabel: '🧭 Personal Assistant Thinking Model',
        assistantModelHint: 'Pick a stronger thinking model for Personal Assistant reviews and research, separate from the fast router.',
        assistantModelModeAuto: 'Auto-pick profile per task (Recommended)',
        assistantModelModeProfile: 'Bind profile',
        assistantModelModeSpecific: 'Specific model',
        assistantModelModeDsh: 'Follow DSH',
        assistantModelAutoDetail: 'Automatically picks the best profile for each task; falls back to Fleet default or Deep/Standard when idle.',
        assistantModelBadgeAuto: 'Auto',
        assistantModelBadgeLocked: 'Locked',
        assistantModelBadgeDsh: 'DSH Default',
        launcherModelAssistantAuto: 'Assistant',
        assistantProactivityLabel: '🌙 Background Autopilot & Routines',
        assistantProactivityHelpLabel: 'How it works & token cost',
        assistantProactivityHint: 'Automatically consolidates recent chats and project memory (.memory/) while idle or overnight, and runs your optional custom routines; only nudges you when an active item is due.',
        assistantProactivityCostHint: 'How it works & token cost: First checks for new chats or project memory (.memory/) changes at 0 tokens (skips when idle with no due custom routines). When needed, sends 1 compact summary request (~2k–8k tokens); custom routines cost 0 tokens when blank or Off.',
        assistantProactivityQuietHoursLabel: 'Quiet hours',
        assistantProactivityQuietHoursPlaceholder: '23:00-08:00',
        assistantProactivityCadenceLabel: 'Scheduled check-in',
        assistantProactivityCadenceOff: 'Off',
        assistantProactivityCadenceWeekly: 'Weekly',
        assistantProactivityCadenceDaily: 'Daily',
        assistantProactivityNudgeLabel: 'Remind me when an active item reaches its due date',
        assistantProactivityDreamNowBtn: 'Run now',
        assistantProactivityDreamRunning: 'Running…',
        assistantProactivityNeverDreamed: 'Not run yet',
        assistantProactivityLastPrefix: 'Last run: ',
        assistantProactivityDreamDoneToast: 'Background run completed: {summary}',
        assistantProactivityDreamSkippedToast: 'Skipped ({reason})',
        assistantProactivityDreamNoDeltaToast: 'No new chats, project memory changes, or due custom routines — skipped (0 tokens).',
        assistantProactivityBadgeOn: 'Enabled',
        assistantProactivityBadgeOff: 'Paused',
        assistantDreamHistoryShow: 'History ({n}) ▾',
        assistantDreamHistoryHide: 'Hide history ▴',
        assistantDreamHistorySources: 'Reviewed {sessions} chats & {memories} project memory (.memory/) docs',
        assistantDreamHistoryWorkspaces: ' · Projects: ',
        assistantDreamHistoryActive: '✅ Updated active items',
        assistantDreamHistoryKnowledge: '🗂️ Refreshed knowledge cards',
        assistantDreamHistoryEvidence: '📝 Added progress notes',
        assistantDreamHistoryJournal: '📝 Saved to assistant journal',
        assistantDreamHistoryInbox: '💡 Added to ideas & inbox',
        assistantDreamHistoryStale: '📌 Project memory update reminders',
        assistantDreamHistoryBlindspots: '👀 Observed habits & reminder candidates',
        assistantDreamHistoryEmpty: 'No new entries needed this run — your personal assistant memory is already up to date.',
        assistantDreamReviewBtn: '🧭 Review with assistant',
        assistantDreamReviewBtnCount: '🧭 Discuss {n} pending items with assistant',
        assistantDreamReviewDraftHeader: 'Please help me review and resolve these items from the latest background organization — confirm each one with me in plain language before updating my notes and priorities:',
        assistantDreamReviewDraftStale: '[Needs reconciliation]',
        assistantDreamReviewDraftInbox: '[Ideas to triage]',
        assistantDreamReviewDraftBlindspots: '[Repeated habit reminders]',
        memAutoPresetLabel: 'Quick preset',
        memAutoPresetSaver: 'Saver (0 bg tokens)',
        memAutoPresetBalanced: 'Balanced',
        memAutoPresetMultiDevice: 'Multi-device sync',
        memAutoPresetAppliedToast: 'Preset applied — click "Save all changes" at the bottom bar to apply.',
        memAutoModelLabel: 'Consolidation model',
        memAutoModelFollow: 'Follow assistant',
        memAutoModelAuxiliary: 'DSH auxiliary (low cost)',
        memAutoModelProfile: 'Profile',
        memAutoModelCustom: 'Specific model',
        memAutoNightlyOverrideLabel: 'Nightly strong model override (optional)',
        memAutoNightlyOverrideClear: 'Same as default',
        memAutoDaytimeIdleLabel: 'Daytime idle light consolidation',
        memAutoIdleMinLabel: 'Idle (min)',
        memAutoCooldownMinLabel: 'Cooldown (min)',
        memAutoNightlyLabel: 'Nightly deep consolidation (runs even in quiet hours)',
        memAutoNightlyModeScheduled: 'Fixed time',
        memAutoNightlyModeQuietIdle: 'Idle in quiet hours',
        memAutoNightlyTimeLabel: 'Run time',
        memAutoCatchUpLabel: 'Catch up once after wake if missed overnight',
        memAutoQuietHoursHint: 'Quiet hours only mute notifications & proactive chats; silent memory consolidation still runs on schedule.',
        memAutoScopesTitle: 'Consolidation scope',
        memAutoScopeAssistant: 'Update personal assistant memory',
        memAutoScopeWorkspaces: 'Auto-update adopted project .memory/ docs',
        memAutoScopeEpisodes: 'Auto-archive missed high-value chats to episodes/',
        memAutoScopeDecisions: 'Allow appending new decisions (never alters old ones)',
        memAutoScopeInboxPrep: 'Auto run read-only background prep for tagged tasks',
        memAutoGitTitle: 'Git auto-sync (multi-device)',
        memAutoSmartSyncLabel: 'Smart Git repo sync (AI handles code + memory together)',
        memAutoSmartSyncHint: 'When repos have uncommitted changes, remote commits, or diverged branches, launches an assistant session to inspect diffs and safely handle pull / commit / push (never force-pushes or commits secrets).',
        memAutoSmartSyncNowBtn: 'Smart sync now',
        memAutoSmartSyncRunning: 'Scanning…',
        memAutoSmartSyncAllClean: 'All adopted Git repos are clean and up to date.',
        memAutoSmartSyncDispatched: 'Launched Smart Git Sync session for {n} repo(s).',
        memAutoHistorySmartGit: '🤖 Smart Git repo sync',
        memAutoHistorySmartGitDesc: 'Assistant session launched for {n} repo(s)',
        memAutoHistorySmartGitOpen: 'Open chat',
        memAutoGitPersonalLabel: 'Personal knowledge repo (global-memory)',
        memAutoGitWorkspaceLabel: 'Project .memory/ default sync',
        memAutoGitModeOff: 'Write only',
        memAutoGitModeCommit: 'Local commit',
        memAutoGitModeSync: 'Auto pull+commit+push',
        memAutoGitDirtyLabel: 'When repo has uncommitted changes',
        memAutoGitDirtyCommitMemory: 'Commit memory only (keep code untouched)',
        memAutoGitDirtyWriteOnly: 'Update clean memory only (no commit)',
        memAutoGitDirtySkip: 'Skip entire repo',
        memAutoGitExcludeEpisodes: 'Exclude .memory/episodes/ when pushing (public repo guard)',
        memAutoAdvancedToggleShow: 'Token budget & advanced ▾',
        memAutoAdvancedToggleHide: 'Hide budget & advanced ▴',
        memAutoSkipNoDelta: 'Skip at 0 tokens when no new commits/chats',
        memAutoMaxWorkspaces: 'Max projects / run',
        memAutoMaxSessions: 'Max chats / run',
        memAutoMinEpisodeTurns: 'Min user turns for auto-episode',
        memAutoCommitPrefix: 'Commit prefix',
        memAutoHistoryWorkspaces: '🗂️ Project .memory/ updates',
        memAutoHistoryPersonalGit: '🔄 Personal knowledge repo sync',
        memAutoHistoryModelPrefix: 'Model: ',
        memAutoRollbackBtn: 'Undo',
        memAutoRollbackDone: 'Memory consolidation rolled back.',
        wsMemPolicyTitle: 'Memory Auto-Consolidation & Git Sync (Override)',
        wsMemPolicyAutoLabel: 'Background consolidation',
        wsMemPolicyGitLabel: 'Git sync mode',
        wsMemPolicyExcludeEpLabel: 'Exclude episodes/ on push',
        wsMemPolicyInherit: 'Inherit global',
        wsMemPolicyEnabled: 'Enable',
        wsMemPolicyDisabled: 'Disable',
        wsMemPolicyExclude: 'Exclude',
        wsMemPolicyInclude: 'Include',
        memAutoGitStatusSynced: 'Synced (pull+commit+push)',
        memAutoGitStatusCommitted: 'Committed locally',
        memAutoGitStatusCommittedLocal: 'Committed locally (remote sync skipped)',
        memAutoGitStatusPushFailed: 'Committed locally, push failed (will retry)',
        memAutoGitStatusDirtyWriteOnly: 'Uncommitted changes present; memory updated without commit',
        memAutoGitStatusWriteOnly: 'Updated files only',
        memAutoGitStatusDetached: 'Detached HEAD; updated files only',
        memAutoGitStatusSkippedGitOp: 'Skipped for safety (Git operation in progress)',
        memAutoGitStatusSkippedDirty: 'Skipped (uncommitted changes)',
        memAutoGitStatusSkippedDiverged: 'Skipped (branch diverged from remote)',
        memAutoGitStatusPullFailed: 'Skipped (pull --ff-only failed)',
        memAutoGitStatusPulledNoChanges: 'Pulled latest; no new memory changes',
        memAutoGitStatusNoChanges: 'No new changes',
        memAutoGitReasonRebase: 'Git rebase in progress',
        memAutoGitReasonMerge: 'Git merge in progress',
        memAutoGitReasonCherryPick: 'Git cherry-pick in progress',
        memAutoGitReasonDirtyNoCommit: 'Uncommitted changes present',
        memAutoGitReasonDirtySkipped: 'Uncommitted changes skipped by policy',
        memAutoGitReasonDirtyBehind: 'Uncommitted code while behind remote; committed locally only',
        memAutoGitReasonDirtyDiverged: 'Uncommitted code on diverged branch; committed locally only',
        memAutoGitReasonDiverged: 'Local and remote branches diverged',
        memAutoGitReasonRebaseConflict: 'Auto-rebase hit a conflict; safely aborted',
        memAutoGitReasonNoUpstream: 'No upstream remote configured',
        memAutoGitReasonFetchFailed: 'Could not reach remote',
        unifiedPickerSearchPlaceholder: 'Search policies, model profiles, or concrete models…',
        unifiedPickerSecStrategies: 'Smart / Quick Policies',
        unifiedPickerSecProfiles: '⭐ My Model Profiles',
        unifiedPickerSecModels: 'All Concrete Models',
        unifiedPickerTagStrategy: 'Policy',
        unifiedPickerTagProfile: 'Profile',
        unifiedPickerProfileAsSlotHint: 'Applies the model bound to this profile',
        notifSectionTitle: '🔔 Browser Notifications & External Push',
        notifSectionHint: 'Get real OS desktop alerts (and tab title badges) even when DSH is in another tab — 0 tokens, no unsolicited AI chats.',
        notifPermGranted: 'Authorized',
        notifPermDefault: 'Not enabled',
        notifPermDenied: 'Blocked by browser',
        notifPermInsecureShort: 'HTTPS / localhost required',
        notifPermInsecure: 'Current URL is plain HTTP on a non-localhost host, so browsers disable OS notifications here. Use an HTTPS reverse proxy (or localhost) for OS alerts; in-app floating alerts, chime, and Webhook push work everywhere.',
        notifPermUnsupportedShort: 'Unsupported',
        notifPermUnsupported: 'This browser context does not support OS Web Notifications (on iOS Safari, add to Home Screen first — or use the optional Webhook below). In-app floating alerts still work.',
        notifPermGrantedToast: 'Browser desktop notifications enabled.',
        notifPermDeniedToast: 'Browser notifications are blocked — allow notifications for this site in browser settings (and verify OS notification settings for this browser).',
        notifRequestPermBtn: 'Enable browser notifications',
        notifTestWebBtn: 'Send test notification',
        notifTestWebOk: 'Test alert sent (floating card + OS notification). If Edge/Chrome showed no OS banner, check macOS/Windows System Settings → Notifications for that browser.',
        notifTriggerSound: 'Gentle chime sound when a new alert arrives',
        notifTriggerDue: 'Active item due / overdue (0-token periodic check)',
        notifTriggerDelegation: 'Async read-only research completed',
        notifTriggerWaiting: 'Project session waiting for approval / reply',
        notifTriggerDone: 'Project session finished',
        notifWebhookToggleShow: 'Mobile lock-screen / Webhook push (optional) ▾',
        notifWebhookToggleHide: 'Hide Webhook settings ▴',
        notifWebhookLabel: 'External Webhook Push (Optional · Zero Dependency)',
        notifWebhookHint: 'Paste 1 URL to receive lock-screen push on iPhone/Android (auto-detects Bark, ntfy, Feishu/Lark, WeCom, DingTalk, or generic JSON POST). Leave empty to disable; respects quiet hours.',
        notifWebhookPlaceholder: 'https://api.day.app/your-bark-key or Feishu/ntfy Webhook URL',
        notifWebhookTestBtn: 'Test push',
        notifWebhookEmptyWarn: 'Please enter a Webhook URL first.',
        notifWebhookTestOk: 'Webhook test succeeded ({provider}).',
        notifWebhookTestFail: 'Webhook test failed: {err}',
        notifWebhookEventsLabel: 'Forward events:',
        notifEventDue: 'Due items',
        notifEventDelegation: 'Research done',
        notifEventWaiting: 'Needs approval',
        notifEventDone: 'Session done',
        reminderOpenAssistantBtn: 'Open assistant →',
        reminderOpenSessionBtn: 'Open session →',
        reminderSnoozeBtn: 'Snooze 1d',
        reminderCompleteBtn: 'Done',
        reminderDismissBtn: 'Dismiss',
        reminderSnoozedToast: 'Snoozed to {due} (updated active.md).',
        reminderCompletedToast: 'Marked item as completed and archived.',
        settingsVersionLabel: 'Superagent Fleet',
        wsExtraDirsChip: '+{count} dirs',
        routingRouterModeAux: 'Follow DSH auxiliary (recommended)',
        routingRouterModeCustom: 'Manual',
        routingRouterAuxHint: 'Automatically follows DSH Settings → Models → Auxiliary Model (zero setup).',
        routingRouterAuxBadge: 'DSH auxiliary',
        assistantHardForgetBtn: 'Hard forget & blocklist',
        assistantHardForgetTitle: 'Hard Forget & Recall Blocklist',
        assistantHardForgetHint: 'Deterministically purge matching assistant memory files, deliverables, SQLite index, and block past chats from resurfacing. For everyday edits, just ask your assistant directly.',
        assistantHardForgetPlaceholder: 'Enter keyword or phrase to completely forget (≥ 2 chars)…',
        assistantHardForgetRunBtn: 'Forget permanently',
        assistantHardForgetEmptyWarn: 'Please enter at least 2 characters.',
        assistantHardForgetDoneToast: 'Forgotten "{query}" (removed {count} entries, deleted {files} files).',
        assistantHardForgetListTitle: 'Active recall blocklist (tombstones)',
        assistantHardForgetListEmpty: 'No active blocklist entries.',
        assistantHardForgetUnforgetBtn: 'Unblock',
        assistantHardForgetUnforgotToast: 'Blocklist entry removed.',
        assistantHardForgetSessionTag: 'Session',
        dreamCustomTitle: '✨ Personal Customization',
        dreamCustomViewStandardBtn: 'View built-in rules',
        dreamCustomStandardModalTitle: 'Built-in Memory Consolidation Rules (Read-only)',
        dreamCustomStandardModalHint: 'This is the exact built-in system prompt used for background memory consolidation. Add your own rules in "Memory preferences" (synced with your personal knowledge repo, never overwritten on upgrade).',
        dreamCustomMemoryTitle: 'Memory preferences',
        dreamCustomMemoryHint: 'Adjust what to keep or skip without affecting upgrades (saved to assistant/.memory/dream-custom.md, max 4000 chars).',
        dreamCustomMemoryPlaceholder: 'e.g. Always track renewal dates for bills/subscriptions; ignore casual small talk or throwaway test scripts.',
        dreamCustomAgentTitle: 'Custom background routine',
        dreamCustomAgentHint: 'Write natural-language instructions for your Personal Assistant to run on schedule (saved to assistant/.memory/dream-agent-task.md). Blank or Off = 0 tokens.',
        dreamCustomAgentPlaceholder: 'e.g. Run my local collection script and report newly captured entries, or scan a notes folder for updates.',
        dreamCustomAgentScheduleLabel: 'Schedule',
        dreamCustomAgentScheduleOff: 'Off',
        dreamCustomAgentScheduleNightly: 'Nightly only',
        dreamCustomAgentScheduleEvery: 'Every run',
        dreamCustomActiveBadge: 'Configured',
        dreamCustomEmptyBadge: 'Not set',
        dreamCustomAgentEmptyBadge: 'Not set (0 tokens)',
        dreamCustomHistoryTitle: '✨ Custom background routine',
        dreamCustomHistoryDesc: 'Launched Personal Assistant session for custom routine',
        dreamCustomHistoryFailedDesc: 'Custom background routine failed to launch: {err}',
        dreamCustomHistoryOpen: 'Open chat',
        settingsUnsavedNotice: 'You have unsaved changes',
        settingsDiscardBtn: 'Discard',
        settingsSaveAllBtn: 'Save all changes',
      },
      zh: {
        meta: { title: 'DSH轻舰队（Superagent Fleet）', description: '给 DeepSeek Harness 装上个人助理、智能调度和跨工具记忆——一个入口管完你所有的 AI 工作。' },
        panelLabel: '轻舰队',
        title: 'DSH轻舰队',
        loading: '加载中…',
        retry: '重试',
        refresh: '刷新',
        back: '返回',
        cancel: '取消',
        dismiss: '关闭',
        workspace: '工作区',
        updated: '更新时间',
        tabOverview: '主控台',
        tabWorkspaces: '工作区',
        tabBots: 'Bot 中心',
        tabSettings: '设置',
        launcherTitle: '想去哪个工作区做什么？',
        launcherHint: '直接说你想做的事，或点击下方工作区胶囊 0 延迟直达原生对话。',
        launcherPlaceholder: '说一句你想做什么，或点选下方工作区直达…（Enter 立即出发）',
        launcherSmartRoute: '⚡ 智能路由',
        launcherSandbox: '🧪 临时沙箱',
        launcherExpertLabel: '+ @Bot',
        launcherExpertNone: '不挂载 Bot',
        launcherSubmit: '出发 →',
        launcherSubmitTarget: '发往 {name} →',
        launcherOpenTarget: '打开 {name} →',
        launcherSubmitSandbox: '发往临时沙箱 →',
        launcherOpenSandbox: '打开临时沙箱 →',
        launcherLaunching: '正在跳转…',
        launcherDraft: '带草稿进输入框 ↗',
        launcherQuickSandbox: '直接进沙箱',
        launcherQuickAssistant: '直接转助理',
        launcherCandidatesTitle: '命中多个候选工作区，点选一个立即出发：',
        routeLockedSandbox: '🧪 已锁定目标：临时沙箱',
        routeLockedWorkspace: '📁 已锁定目标：{name}',
        routeUnlockBtn: '恢复智能路由',
        routePreviewPureNav: '⚡ 将打开空白对话：{name}',
        routePreviewByName: '⚡ 将发往：{name}（命中项目名称）',
        routePreviewThinking: '🤔 智能路由判断中…',
        routePreviewByLlm: '⚡ 将发往：{name}（{reason}）',
        routePreviewUnavailable: '⚠️ 路由模型不可用，请点击上方胶囊选择工作区',
        routePreviewSmartReady: '⚡ 出发时智能识别（非具体项目事务默认转交个人助理）',
        routePreviewDegradedTag: '兜底',
        tierFast: '⚡ 快速',
        tierStandard: '● 标准',
        tierDeep: '🧠 深度',
        tierDefault: '○ 默认',
        tierAutoFollow: '跟随路由建议',
        settingsRoutingSection: '智能路由与模型',
        routingEnabledLabel: '启用快速模型智能路由',
        routingEnabledHint: '输入达到触发字数且停手 750ms 后自动预热判断所属项目；非具体项目事务平滑转交个人助理。',
        routingLlmUnavailableHint: '当前宿主未暴露 LLM 服务，将降级为工作区名称直配。',
        routingTierUseDefault: '使用 DSH 默认模型',
        routingRouterModelLabel: '路由判断模型',
        routingRouterModelHint: '仅用于判断该去哪个工作区；留空直接使用 DSH 默认模型。项目超过 5 个时建议选 7B+ 或轻量 MoE 模型以保证准确度。',
        routingEffectiveModel: '当前生效模型',
        routingLastErrorNote: '最近一次调用异常：{err}',
        routingMinCharsLabel: '打字预热字数阈值',
        routingMinCharsHint: '输入达到该字数且停手 750ms 后在后台预热判断；少于该字数不调模型，按 Enter 仍会触发路由。',
        routingTieringEnabledLabel: '按任务自动选择模型档案',
        routingTieringEnabledHint: '路由器会从下方已启用档案中挑选最匹配的一项；仅对新建会话局部生效，绝不改动 DSH 全局默认。',
        routingTierFastLabel: '⚡ 快速档',
        routingTierFastHint: '用于快问快答、查询、简单整理与小改动。',
        routingTierStandardLabel: '● 标准档',
        routingTierStandardHint: '用于日常编写、文档起草、常规开发与修 Bug（留空即用 DSH 默认）。',
        routingTierDeepLabel: '🧠 深度档',
        routingTierDeepHint: '用于深度调研、复杂方案、架构设计与多文件重构。',
        routingAdvancedToggle: '高级路由偏好',
        routingAdvancedCount: '已配 {count} 项',
        routingRulesLabel: '偏好路由规则（每行一条）',
        routingRulesHint: '稳定注入路由器系统提示词，最多 20 条。',
        routingRulesPlaceholder: '例如：灵感、想法、推演类话题 → my-deep-research',
        routingWorkspaceTiersLabel: '工作区固定档位',
        routingWorkspaceTiersHint: '命中对应工作区时优先使用该固定档位（可覆盖路由建议）。',
        routingWorkspacesManageHint: '各项目的路由名片、常用别名、负责话题与固定模型策略已统一收口至「工作区」页签管理。',
        routingGoWorkspacesBtn: '前往工作区配置 →',
        routingTestBtn: '测试路由模型',
        routingTestInputPlaceholder: '可选：输入自定义测试句子…',
        routingTesting: '测试中…',
        routingTestOk: '路由正常（{ms}ms）→ {target} · {tier}',
        routingTestOkNoTier: '路由正常（{ms}ms）→ {target}',
        routingTestFail: '路由测试失败：{err}',
        routePreviewOverrideHint: '点上方胶囊可改选',
        routePreviewCandidates: '⚡ 命中多个工作区：',
        routePreviewSandbox: '🧪 未命中具体项目，将前往：临时沙箱',
        liveSectionTitle: '会话与任务动态',
        liveWaitingBadge: '等你拍板',
        liveUnreadBadge: '刚跑完未读',
        liveRunningBadge: '后台运行中',
        liveIdleBadge: '近期会话',
        liveCompletedBadge: '已完成',
        liveRecentSubheading: '近期已完成',
        liveShowMore: '展开全部（{count}）',
        liveShowLess: '收起',
        liveResumeBtn: '拉起 →',
        liveViewBtn: '查看 →',
        advisorSectionTitle: '全局智能建议',
        advisorRefreshBtn: '✨ AI 梳理全貌',
        advisorViewLastBtn: '查看上次梳理',
        advisorPanelTitle: '✨ AI 跨项目梳理',
        advisorCollapseBtn: '收起',
        advisorRefreshing: '梳理中…',
        advisorEmpty: '当前很清爽，暂无待确认会话、未提交改动或 NOW.md 待办事项。',
        advisorSourceLlm: 'AI 深度梳理',
        advisorSourceDet: '实时规则摘要',
        advisorLaunchBtn: '一键拉起 →',
        advisorDraftBtn: '带草稿进入 ↗',
        advisorPriorityHigh: '优先',
        advisorPriorityMedium: '建议',
        advisorPriorityNormal: '待办',
        panoramaSectionTitle: '项目记忆全貌',
        panoramaEmpty: '暂未接管项目工作区；到「工作区」页签一键零侵入接管后，这里将聚合展示各项目 NOW.md 进展与脉搏。',
        panoramaEmptyAction: '去工作区接管 →',
        panoramaNoNow: '尚未开启 .memory/NOW.md，可直接新建对话或按需开启记忆。',
        panoramaContinueBtn: '继续上次会话',
        panoramaNewChatBtn: '新开对话 →',
        panoramaDirtyHint: '点击带检查草稿进入该工作区输入框',
        panoramaDraftHint: '带草稿 ↗',
        dockHomeBtn: '🏠 Fleet',
        dockBadgeWaiting: '待确认',
        dockBadgeUnread: '已完成',
        dockBadgeRunning: '运行中',
        dockRemoveRecent: '从快捷条移出',
        dockJumpedHint: '已为你打开新会话：',
        dockJumpTargetBtn: '进入目标会话 →',
        headerSandboxLabel: '历史沙箱',
        headerSandboxBadge: '🧪 历史沙箱',
        headerMainLabel: 'Fleet 主工作区',
        headerHomeTitle: '返回 Fleet 主控台',
        landingRoutedSandbox: '🧪 历史沙箱会话',
        landingRoutedWorkspace: '⚡ 已智能路由至「{name}」',
        landingBackFleetBtn: '回主台重选',
        onboardTitle: '初始化 Fleet 主目录',
        onboardIntro: '请确认 Fleet 主工作区路径。初始化不会修改任何业务项目目录。',
        controlRoot: '控制目录',
        defaultRoot: '默认 ~/superagent-fleet（可在插件配置 controlRoot 中修改）',
        rootLabel: '控制目录路径',
        rootPlaceholder: '留空使用默认；必须是绝对路径',
        initButton: '初始化',
        initDone: 'Fleet 主目录已初始化。',
        workspacesDesc: '接管完全零侵入：仅授权智能路由、脉搏监控并从 README 提取路由名片；是否开启 .memory/ 项目记忆可按项目按需决定。',
        wsNone: '没有发现 DSH 工作区。',
        wsFilterAll: '全部',
        wsFilterAdopted: '已接管',
        wsFilterUnadopted: '未接管',
        wsSearchPlaceholder: '按名称或路径搜索工作区…',
        wsFilterEmpty: '没有匹配当前筛选条件的工作区。',
        wsSelectAllUnadopted: '全选未接管',
        wsSelectedCount: '已选 {count} 项',
        wsBatchAdopt: '批量接管 ({count})',
        wsClearSelection: '取消选择',
        wsSystemCountNote: '已自动隐藏 {count} 个 Fleet 系统目录（主工作区 / 个人助理）',
        sourceDsh: 'DSH 工作区',
        sourceLegacy: '旧登记',
        adoptedChip: '已接管',
        notAdoptedChip: '未接管',
        memEnabledChip: '记忆：已开启',
        memEnabledCountChip: '记忆：已开启（{count} 份）',
        memDisabledChip: '记忆：未开启',
        memEnableBtn: '开启记忆',
        memManageBtn: '记忆设置',
        wsProfilePrefix: '路由名片',
        wsAliasesPrefix: '别名',
        wsTopicsPrefix: '话题',
        wsSessions: '会话',
        wsOpenChatBtn: '新开对话',
        wsRoutingBtn: '路由配置',
        wsRoutingTitle: '工作区路由配置 — {name}',
        wsRoutingProfileLabel: '路由名片（一句话定位）',
        wsRoutingProfilePlaceholder: '例如：DeepSeek Harness 多工作区调度插件与客户端',
        wsRoutingAliasesLabel: '常用别名 / 简称（逗号分隔）',
        wsRoutingAliasesPlaceholder: '例如：车队, fleet, 插件',
        wsRoutingAliasesHint: '纯导航（如「去车队」）0ms 直达；同时提供给 AI 路由参考。',
        wsRoutingTopicsLabel: '负责话题 / 业务关键词（逗号分隔）',
        wsRoutingTopicsPlaceholder: '例如：灵感, 点子, 推演, 深度调研',
        wsRoutingTopicsHint: '帮助 AI 更准确理解该工作区承接哪些类型的问题。',
        wsRoutingTierLabel: '固定模型档位',
        wsRoutingSave: '保存配置',
        wsRoutingSaved: '工作区路由配置已保存。',
        adopt: '接管',
        unadopt: '取消接管',
        adoptDone: '工作区已接管（未修改项目文件）。',
        adoptDoneWithProfile: '工作区已接管（未修改项目文件）· 已提取名片：{profile}',
        unadoptDone: '已取消接管。',
        memInitTitle: '开启 .memory/ 工作区记忆',
        memInitDesc: '仅写入 .memory/PROTOCOL.md 作为记忆标记与协议；不预设空模板，所有记忆文档按需懒生成。',
        memInitExistingDocs: '检测到已有 {count} 份 .memory/ 文档，将原封不动保留。',
        memInitAgentsBackupNote: '检测到已有 AGENTS.md：将在 Fleet 控制目录 backups/ 备份原文件后再追加 2 行极薄指针（绝不在仓库根目录留 .bak 文件）。',
        memInitAgentsSection: 'AGENTS.md 入口处理',
        memInitAgentsPointer: '（推荐）在 AGENTS.md 末尾追加 2 行极薄指针（无 AGENTS.md 时建极简入口）',
        memInitAgentsNone: '完全不修改 AGENTS.md（纯靠 .memory/ 标记与本机全局 Skill/Hook 识别）',
        memInitContentSection: '初始内容',
        memInitContentEmpty: '仅开启记忆标记（零 Token 消耗，随用随记）',
        memInitContentScan: '开启并顺便扫描项目现状（拉起只读调研会话，生成真实 NOW / architecture）',
        memInitSkillTip: '提示：安装本仓库 skills/superagent-fleet-memory 全局 Skill（Fleet 轻记忆）后，在 Antigravity / Claude Code / Codex / Cursor / WorkBuddy 打开该项目将自动保持一致行为。',
        memInitConfirmBtn: '确认开启 .memory/',
        memInitRunning: '开启中…',
        memInitDone: '已开启 .memory/ 工作区记忆。',
        memInitDoneWithScan: '已开启 .memory/ 记忆，并拉起初始项目扫描对话。',
        botProfileEmpty: '暂无路由名片 — 可从 README 刷新或手动填写一句话定位。',
        botProfilePlaceholder: '一句话说明项目定位与关键词，供智能路由识别…',
        botProfileEditBtn: '编辑名片',
        botProfileRefreshBtn: '从 README 刷新',
        botProfileHint: '智能路由按此简介识别项目归属，改完 README 后可点此刷新',
        botProfileSaved: '路由名片已更新。',
        botProfileRefreshed: '已从项目 README 刷新路由名片。',
        botProfileNoMatch: '未从 README 或 package.json 提取到有效摘要，可手动编辑名片。',
        adoptScanning: '正在扫描 {count} 个工作区…',
        adoptScanFailed: '扫描失败',
        adoptBatchDone: '已成功接管 {count} 个工作区。',
        adoptBatchPartial: '完成接管 {ok} 个，失败 {fail} 个。',
        adoptCancelBtn: '取消',
        projectBotLabel: '项目 Bot',
        expertBotLabel: '专家 Bot',
        botNoneNew: '还没有 Fleet Bot。',
        botFilterAll: '全部',
        botFilterProject: '项目 Bot',
        botFilterExpert: '专家 Bot',
        botSearchPlaceholder: '搜索 Bot 名称或职责…',
        botCreateOpen: '新建专家 Bot',
        botCreateTitle: '新建跨项目专家 Bot',
        botCreateName: 'Bot 名称',
        botCreateNamePlaceholder: '例如：部署助手、SQL 审查专家',
        botCreateDesc: '职责简介',
        botCreateDescPlaceholder: '一句话说明它擅长什么、什么时候 @ 它',
        botCreateInstructions: '详细职责说明（可选，Markdown）',
        botCreateInstructionsPlaceholder: '可填写工作流程、规范约束或常用检查清单…',
        botCreateSubmit: '创建 Bot',
        botCreateSuccess: '专家 Bot 已创建：@{id}',
        memoryLabel: '查看记忆',
        memoryHide: '收起记忆',
        memoryCount: '条目数',
        memoryEmpty: '暂无记忆条目。',
        memoryAddPlaceholder: '写一条记忆，例如"本仓库统一用 pnpm"',
        memoryAddButton: '添加',
        memoryAdded: '记忆已添加。',
        memoryRevoked: '记忆已撤回。',
        memoryRevokedChip: '已撤回',
        memoryDeleted: '记忆已删除。',
        revokeMemory: '撤回',
        deleteMemory: '删除',
        restoreMemory: '恢复',
        memoryRestored: '记忆已恢复。',
        editMemory: '编辑',
        saveMemory: '保存',
        memoryUpdated: '记忆已更新。',
        memFilterAll: '全部',
        showInactiveMemories: '显示已撤回/已取代',
        memScopeShared: '共享',
        memScopePrivate: '私有',
        memWorkspaceReadonlyNote: '工程目录记忆（AGENTS.md + .memory/ 架构文件）。',
        memExpertLayeredNote: '知识目录记忆（AGENTS.md 索引 + 专题文档 + archive/）。',
        settingsIgnored: '忽略的工作区路径',
        settingsIgnoredHint: '不在工作区列表或脉搏中扫描的路径（逗号或换行分隔）',
        settingsWorkspaceSummaryTitle: '工作区接管',
        settingsWorkspaceSummaryText: "已接管 {adopted} / 共 {total} 个工作区",
        settingsWorkspaceManage: '前往管理',
        settingsPathsSection: '主工作区与存储路径',
        settingsEditPaths: '修改路径',
        settingsEditPathsTitle: '修改存储路径',
        settingsPathsUpdated: '路径设置已更新。',
        settingsPrefsSection: '工作流偏好',
        settingsSecuritySection: '安全与过滤规则',
        pulseRefreshButton: '刷新脉搏',
        pulseDirty: '未提交改动',
        pulseClean: '干净',
        pulseActiveSessions: '活跃会话',
        pulseLastCommit: '最近提交',
        settingDefaultHomeScreen: '打开 DSH 时默认显示 Fleet 主控台',
        settingDefaultHomeScreenHint: '启动时自动进入 Fleet 唯一主界面（可随时从左侧栏或会话顶栏返回）。',
        settingSensitivePaths: '敏感路径清单',
        settingSensitivePathsHint: '涉及这些路径的敏感操作前提醒确认（逗号或换行分隔）',
        settingSaveButton: '保存设置',
        settingSaved: '设置已保存。',
        openSessionUnavailable: '无法打开会话，请在侧栏进入对应工作区。',
        routerSessionLabel: '主工作区路径',
        routerSessionCount: '主工作区会话数',
        agentsDocState: '行为规则（AGENTS.md）',
        agentsDocCurrent: '已是最新版本',
        agentsDocOutdated: '旧版本（面板保留你的修改，不自动覆盖）',
        agentsDocMissing: '尚未写入（首次打开时自动创建）',
        openRouterSessionBtn: '打开主工作区对话',
        initConfirmTitle: '首次启用路径确认',
        initConfirmDesc: '请确认 Fleet 主工作区与全局记忆 / 个人助理路径，确认后将初始化目录结构。',
        initControlRootLabel: 'Fleet 主工作区路径',
        initGlobalMemoryLabel: '全局通用记忆 / 本地知识库路径',
        assistantWorkspacePathLabel: '个人助理目录',
        initConfirmBtn: '确认路径并初始化',
        initConfirmDone: '已完成路径确认与初始化。',
        atSectionBots: 'Fleet Bot',
        atCategoryExperts: '专家 Bot',
        atCategoryProjects: '项目 Bot',
        atCategoryExpertsDesc: '{n} 位跨项目专家 · 点击或按 Tab 展开',
        atCategoryProjectsDesc: '{n} 个工作区接口人 · 点击或按 Tab 展开',
        memKind_rule: '遵守规则',
        memKind_profile: '项目了解',
        memKind_experience: '历史经验',
        memKind_belief: '判断认知',
        memMode_evidence: '证据',
        memMode_inference: '推断',
        memSrc_user: '用户',
        memSrc_task: '结单',
        memSrc_handoff: '交接',
        memSrc_dream: '整理',
        memSrc_legacy: '迁移',
        memSrc_agent: 'Agent',
        memSrc_workspace: '工作区记忆',
        memDormantChip: '休眠',
        memSupersededChip: '已被取代',
        memConflictChip: '冲突',
        patchSection: '待确认提案',
        patchApply: '确认写回',
        patchReject: '拒绝',
        patchApplied: '提案已生效。',
        patchRejected: '提案已拒绝。',
        patchSrc_task: '结单提炼',
        patchSrc_dream: '自动整理',
        patchSrc_user: '显式教条',
        patchAction_add: '新增',
        patchAction_demote: '降低重要度',
        patchAction_dormant: '标记休眠',
        patchAction_delete: '删除',
        patchAction_conflict: '标记冲突',
        dreamButton: '整理记忆',
        dreamDone: '整理完成。',
        chatButton: '和它聊',
        openProjectChatButton: '进项目聊',
        chatUnsupported: '未找到该项目 Bot 对应的工作区。',
        botProposalSection: '建 Bot 提案',
        botProposalConfirm: '确认创建',
        botProposalApplied: 'Bot 已创建。',
        botProposalRejected: '提案已拒绝。',
        conflictPairLabel: '与另一条冲突',
        pendingBadge: '待确认',
        proposalExpired: '已过期（>7 天）',
        timeJustNow: '刚刚',
        timeMinutesAgo: '{n} 分钟前',
        timeHoursAgo: '{n} 小时前',
        templateProjectChip: '工程目录',
        templateKnowledgeChip: '知识目录',
        memCopyPath: '复制路径',
        memPathCopied: '目录路径已复制。',
        memOpenInSessionSidebar: '进 Bot 会话（原生边栏看/改）',
        memQuickPeekHint: '只读速览 · 在 Bot 会话右侧栏看排版或直接让它修改',
        memArchivesHeader: '归档 / 讨论原片（{count} 份）',
        memArchivesExpand: '浏览归档',
        memArchiveEmptyHint: '暂无归档或原片；过时文档和长讨论原片后续会收到这里，平时不占上下文。',
        memLegacyDrawerTitle: '旧版兼容条目（{count}）',
        confirm: '确定',
        deleteBtn: '删除',
        modelPickerTitle: '选择模型',
        modelPickerSearchPlaceholder: '搜索供应商或模型名称…',
        modelPickerClearBtn: '清除 / 跟随默认',
        modelPickerEffortLabel: '思考强度（Reasoning Effort）',
        modelPickerEffortDefault: '默认',
        modelPickerEffortsUnit: '档思考',
        modelPickerNoCatalog: 'DSH 宿主暂未返回可用模型目录。',
        modelPickerNoMatch: '未找到匹配的模型。',
        modelPickerPlaceholder: '点击选择模型…',
        defaultModelLabel: 'Fleet 默认兜底模型',
        defaultModelHint: '当未命中特定档案或关闭自动选型时强制使用，彻底告别沿用 DSH 上一次切过模型的盲盒。',
        defaultModelLockedBadge: '已锁定兜底',
        defaultModelDshBadge: '跟随 DSH',
        defaultModelModeProfile: '指定档案',
        defaultModelModeSpecific: '具体模型',
        defaultModelModeDsh: '跟随 DSH',
        defaultModelDshWarnHasProfiles: '当前仍跟随 DSH 上一次使用的模型。点击下方任意已启用档案卡片的「设为兜底」即可锁定确定默认。',
        defaultModelDshWarnEmpty: '当前仍跟随 DSH 上一次使用的模型。给下方档案绑定模型或在此指定具体模型即可锁定。',
        defaultModelLockedToast: '已更新 Fleet 默认兜底模型。',
        routingPriorityLabel: '新建对话选模型顺序：',
        routingPriorityChain: '首页临时手选 › 个人助理/项目单独指定 › 自动选档案 › 默认兜底',
        routingTieringShortLabel: '自动选档案',
        routingTestPassBadge: '命中',
        routingTestFailBadge: '已降级',
        routingTestReasonLabel: '判断理由',
        profileGalleryTitle: '模型档案画廊',
        profileGalleryCount: '已启用 {active} / {total}',
        profileGalleryEmpty: '暂无模型档案，点击「+ 添加档案」从预设模板快速创建。',
        profileAddBtn: '+ 添加档案',
        profileDefaultBadge: '📌 默认兜底',
        profileReadyBadge: '已启用',
        profileUnboundTag: '待配模型',
        profileClickBindModel: '点击绑定模型…',
        profileQuickSwapHint: '点击直接快速更换模型或思考强度',
        profileQuickSwapTitle: '为「{name}」选择模型',
        profileNoDescHint: '尚未填写适用场景，点击「编辑」补充说明以帮助路由器精准命中。',
        profileSetDefaultBtn: '设为兜底',
        profileEditBtn: '编辑',
        profileSavedToast: '模型档案已保存。',
        profileDeletedToast: '模型档案已删除。',
        profileModalAddTitle: '添加模型档案',
        profileModalEditTitle: '编辑档案：{name}',
        profileModalSaveBtn: '保存档案',
        profileTplSectionTitle: '一键预填模板（点选后只需绑定模型）',
        profileTplExpandBtn: '展开预填模板',
        profileTplAddedBadge: '已添加',
        profileIconLabel: '图标',
        profileNameLabel: '档案名称',
        profileNamePlaceholder: '如：主力编码、深度架构、写作调研',
        profileModelLabel: '绑定模型与思考强度',
        profileModelUnboundPlaceholder: '点击选择模型（可暂留空，绑定后即激活参与路由）',
        profileModelPickerTitle: '为档案绑定模型',
        profileModelUnbindBtn: '解除模型绑定',
        profileWhenToUseLabel: '什么场景下应该选这个档案？',
        profileWhenToUsePlaceholder: '用一句话描述适用任务、复杂度或模型特长…',
        profileWhenToUseHint: '会直接提供给路由模型作为选型依据，写得越清晰命中越准。',
        profileSetAsDefaultCheck: '同时设为 Fleet 默认兜底模型',
        profileTplGroupCore: '核心默认模板',
        profileTplGroupEng: '工程与开发',
        profileTplGroupContent: '内容与调研',
        profileTplGroupSpec: '专项与合规',
        profileTplQuickName: '轻量速答',
        profileTplQuickDesc: '简单问答、查资料、翻译改写、解释概念、简单命令或单行小改',
        profileTplStandardName: '日常主力',
        profileTplStandardDesc: '常规开发编码、修 bug、写测试、整理文档与绝大多数日常任务',
        profileTplDeepName: '深度攻坚',
        profileTplDeepDesc: '复杂架构设计、疑难根因排查、多文件大重构、深度推理与严格评审',
        profileTplWritingName: '写作与调研',
        profileTplWritingDesc: '长文档阅读总结、方案撰写、文章与文案创作、多资料对比调研',
        profileTplFrontendName: '前端与视觉',
        profileTplFrontendDesc: 'UI 页面设计、CSS 布局动画、组件交互打磨、截图还原与视觉审校',
        profileTplReviewName: '代码审查',
        profileTplReviewDesc: 'PR Review、边界条件审计、安全漏洞检查与并发/性能隐患排查',
        profileTplDevopsName: '运维与排障',
        profileTplDevopsDesc: 'Shell/Docker/K8s 脚本、CI/CD 流水线、服务器日志排错与环境配置',
        profileTplDataName: '数据与分析',
        profileTplDataDesc: 'SQL 编写优化、数据清洗脚本、报表指标拆解与实验结果分析',
        profileTplLongCtxName: '超长上下文',
        profileTplLongCtxDesc: '整库源码通读、百页 PDF/长日志梳理、多文件跨模块信息汇总',
        profileTplTranslateName: '精准翻译',
        profileTplTranslateDesc: '中英技术文档互译、本地化润色、双语专业术语校对',
        profileTplBrainstormName: '创意与产品',
        profileTplBrainstormDesc: '产品需求拆解、命名与文案发散、交互原型构思与用户视角评审',
        profileTplVisionName: '多模态识图',
        profileTplVisionDesc: '截图报错分析、架构图/设计稿解读、图表与文档 OCR 提取',
        profileTplPrivacyName: '本地与隐私',
        profileTplPrivacyDesc: '涉及敏感配置、内部资料或私密数据的离线/本地模型处理',
        profileTplEconomyName: '极致省钱',
        profileTplEconomyDesc: '批量重复处理、格式转换、简单摘要等对成本极度敏感的跑腿任务',
        wsRoutingModelPolicyLabel: '默认模型策略',
        wsRoutingModelAuto: '跟随智能路由',
        wsRoutingModelProfile: '固定档案',
        wsRoutingModelSpecific: '固定模型',
        wsRoutingSelectProfilePlaceholder: '选择一个模型档案…',
        launcherModelWsFixed: '项目固定',
        launcherModelFleetDefault: '默认',
        launcherModelDshDefault: 'DSH',
        launcherModelAutoSmart: '✨ 智能自动选择',
        launcherModelAutoDefault: '📌 使用 Fleet 默认',
        launcherModelPickAny: '🔍 搜索指定任意模型…',
        launcherModelPickAnyTitle: '为本次发射指定模型',
        launcherModelResetAuto: '恢复自动选择',
        launcherAssistant: '🧭 个人助理',
        launcherSubmitAssistant: '问个人助理 →',
        launcherOpenAssistant: '打开个人助理 →',
        launcherResumeAssistant: '继续助理对话 →',
        launcherBootstrapAssistant: '一键建档 →',
        routeLockedAssistant: '🧭 已锁定目标：个人助理',
        routePreviewAssistant: '🧭 全局盘点与评审 — 将前往：个人助理',
        routePreviewAssistantDefault: '🧭 未命中具体项目，将交由：个人助理',
        headerAssistantLabel: '个人助理',
        headerAssistantBadge: '🧭 个人助理',
        landingRoutedAssistant: '🧭 已路由至「个人助理」',
        assistantQuickBtn: '🧭 找助理盘点',
        assistantBootstrapBtn: '🧭 助理建档',
        assistantQuickReviewPrompt: '请结合我所有已接管项目的最新进展、近期提交与活跃会话，以及我的个人重点，帮我盘点当下最优先的 1-3 件事和具体下一步。',
        assistantBootstrapDraftPrompt: '请扫描我近 30 天的各项目记忆与近期对话，帮我整理一份个人背景、当前重点与暂缓事项清单，以及做事原则和需要提醒我的老毛病草稿，确认后再保存。',
        liveFailedBadge: '执行异常',
        assistantModelLabel: '🧭 个人助理思考模型',
        assistantModelHint: '给个人助理单独指定一个更擅长思考的模型，用于跨项目排优先级、复盘和调研；不影响路由小模型。',
        assistantModelModeAuto: '随任务自动选档案（推荐）',
        assistantModelModeProfile: '绑定档案',
        assistantModelModeSpecific: '具体模型',
        assistantModelModeDsh: '跟随 DSH',
        assistantModelAutoDetail: '会根据每次任务自动选最合适的模型档案；无路由输入时顺延至 Fleet 默认或「深度攻坚 / 日常主力」。',
        assistantModelBadgeAuto: '自动选型',
        assistantModelBadgeLocked: '已指定',
        assistantModelBadgeDsh: '跟随 DSH',
        launcherModelAssistantAuto: '个人助理',
        assistantProactivityLabel: '🌙 后台值守与例行任务',
        assistantProactivityHelpLabel: '查看运行逻辑与 Token 耗费说明',
        assistantProactivityHint: '你空闲或夜间时自动整理近期对话与项目记忆（.memory/），并按需运行你配置的自定义后台例行任务；仅在待办事项到期或逾期时才会轻提醒你。',
        assistantProactivityCostHint: '怎么跑与耗多少额度：每轮先免费检查是否有新对话或项目记忆（.memory/）变动（无变动且无自定义任务时直接跳过，0 消耗）；有变化时仅发 1 次后台整理请求（通常约 2千–8千 Token）；自定义后台任务留空或关闭时 0 消耗。',
        assistantProactivityQuietHoursLabel: '免打扰时段',
        assistantProactivityQuietHoursPlaceholder: '23:00-08:00',
        assistantProactivityCadenceLabel: '定期复盘提醒',
        assistantProactivityCadenceOff: '关闭',
        assistantProactivityCadenceWeekly: '每周一次',
        assistantProactivityCadenceDaily: '每天一次',
        assistantProactivityNudgeLabel: '当待办事项临近或超过期限时提醒我',
        assistantProactivityDreamNowBtn: '立即运行一轮',
        assistantProactivityDreamRunning: '运行中…',
        assistantProactivityNeverDreamed: '还没有运行过',
        assistantProactivityLastPrefix: '上次运行：',
        assistantProactivityDreamDoneToast: '本轮后台值守完成：{summary}',
        assistantProactivityDreamSkippedToast: '本次已跳过（{reason}）',
        assistantProactivityDreamNoDeltaToast: '近期无新增记忆变动，且无待执行的自定义任务，已跳过（0 消耗）',
        assistantProactivityBadgeOn: '已开启',
        assistantProactivityBadgeOff: '未开启',
        assistantDreamHistoryShow: '查看记录 ({n}) ▾',
        assistantDreamHistoryHide: '收起记录 ▴',
        assistantDreamHistorySources: '本次参考了 {sessions} 场对话、{memories} 份项目记忆（.memory/）',
        assistantDreamHistoryWorkspaces: ' · 涉及项目：',
        assistantDreamHistoryActive: '✅ 更新了活跃事项',
        assistantDreamHistoryKnowledge: '🗂️ 刷新了知识卡片',
        assistantDreamHistoryEvidence: '📝 新增了进展记录',
        assistantDreamHistoryJournal: '📝 记进助理纪要（journal）',
        assistantDreamHistoryInbox: '💡 收进待办灵感池（inbox）',
        assistantDreamHistoryStale: '📌 项目记忆更新提醒',
        assistantDreamHistoryBlindspots: '👀 观察到的习惯与提醒候选',
        assistantDreamHistoryEmpty: '本次检查后没有需要新增的条目，个人助理记忆已是最新。',
        assistantDreamReviewBtn: '🧭 带给助理对账/消化',
        assistantDreamReviewBtnCount: '🧭 有 {n} 项待你拍板，带给助理聊聊',
        assistantDreamReviewDraftHeader: '请帮我核对并处理这轮后台整理出来的几件事，用大白话逐项向我确认后再帮我更新个人重点和备忘：',
        assistantDreamReviewDraftStale: '【待对账项】',
        assistantDreamReviewDraftInbox: '【待筛选灵感】',
        assistantDreamReviewDraftBlindspots: '【多次留意到的习惯提醒】',
        memAutoPresetLabel: '快捷预设',
        memAutoPresetSaver: '省流模式',
        memAutoPresetBalanced: '均衡模式',
        memAutoPresetMultiDevice: '多设备全自动',
        memAutoPresetAppliedToast: '已套用预设，点击底部悬浮条「保存全部更改」生效。',
        memAutoModelLabel: '整理专用模型',
        memAutoModelFollow: '跟随助理',
        memAutoModelAuxiliary: 'DSH 辅助模型（省流）',
        memAutoModelProfile: '模型档案',
        memAutoModelCustom: '指定模型',
        memAutoNightlyOverrideLabel: '夜间深度整理单独指定模型（可选）',
        memAutoNightlyOverrideClear: '与默认整理模型一致',
        memAutoDaytimeIdleLabel: '白天空闲轻整理',
        memAutoIdleMinLabel: '空闲(分)',
        memAutoCooldownMinLabel: '冷却(分)',
        memAutoNightlyLabel: '夜间深度整理（不受免打扰拦截）',
        memAutoNightlyModeScheduled: '固定时间',
        memAutoNightlyModeQuietIdle: '进免打扰空闲即跑',
        memAutoNightlyTimeLabel: '执行时间',
        memAutoCatchUpLabel: '昨晚合盖错过时次日唤醒补跑 1 次',
        memAutoQuietHoursHint: '免打扰时段只静音桌面通知与主动打扰，不阻止夜间静默整理。',
        memAutoScopesTitle: '整理范围与能力',
        memAutoScopeAssistant: '自动更新个人助理 4 层记忆',
        memAutoScopeWorkspaces: '自动更新已开启 .memory/ 的项目记忆',
        memAutoScopeEpisodes: '夜间自动补捞漏网高价值讨论（episodes/）',
        memAutoScopeDecisions: '允许夜间向 decisions.md 追加新拍板（绝不改旧定论）',
        memAutoScopeInboxPrep: '自动为 [待调研]/[待备料] 事项发起后台只读调研',
        memAutoGitTitle: 'Git 自动同步（跨设备无缝续接）',
        memAutoSmartSyncLabel: 'Git 仓库智能同步（由 AI 综合处理代码与记忆）',
        memAutoSmartSyncHint: '发现未提交改动、远端新提交或分支分叉时，拉起个人助理会话查看真实 diff，综合判断并连同 .memory/ 一起处理 pull / commit / push（绝不强推、拦截密钥）。',
        memAutoSmartSyncNowBtn: '立即智能同步',
        memAutoSmartSyncRunning: '扫描中…',
        memAutoSmartSyncAllClean: '所有已接管 Git 仓库均已干净对齐，无需同步。',
        memAutoSmartSyncDispatched: '已为 {n} 个仓库拉起智能同步会话。',
        memAutoHistorySmartGit: '🤖 Git 仓库智能同步',
        memAutoHistorySmartGitDesc: '已拉起助理会话综合处理 {n} 个仓库',
        memAutoHistorySmartGitOpen: '查看会话',
        memAutoGitPersonalLabel: '个人知识库（global-memory）',
        memAutoGitWorkspaceLabel: '项目 .memory/ 记忆默认同步',
        memAutoGitModeOff: '仅写文件',
        memAutoGitModeCommit: '仅本地提交',
        memAutoGitModeSync: '自动同步 pull+commit+push',
        memAutoGitDirtyLabel: '仓库有未提交代码改动时',
        memAutoGitDirtyCommitMemory: '仅独立提交记忆（不动业务改动）',
        memAutoGitDirtyWriteOnly: '只更新未冲突记忆（不提交）',
        memAutoGitDirtySkip: '跳过整个仓库',
        memAutoGitExcludeEpisodes: '推送远端时排除 .memory/episodes/（公开仓隐私保护）',
        memAutoAdvancedToggleShow: 'Token 预算与高级选项 ▾',
        memAutoAdvancedToggleHide: '收起预算与高级选项 ▴',
        memAutoSkipNoDelta: '无新增提交或对话时 0 消耗跳过',
        memAutoMaxWorkspaces: '单次最多整理项目数',
        memAutoMaxSessions: '单次最多消化会话数',
        memAutoMinEpisodeTurns: '补捞原片最少有效轮数',
        memAutoCommitPrefix: '记忆提交前缀',
        memAutoHistoryWorkspaces: '🗂️ 自动更新的项目记忆',
        memAutoHistoryPersonalGit: '🔄 个人知识库 Git 同步',
        memAutoHistoryModelPrefix: '模型：',
        memAutoRollbackBtn: '回退',
        memAutoRollbackDone: '已回退该次记忆整理改动。',
        wsMemPolicyTitle: '记忆自动整理与 Git 同步（单项目覆写）',
        wsMemPolicyAutoLabel: '自动整理',
        wsMemPolicyGitLabel: 'Git 同步',
        wsMemPolicyExcludeEpLabel: '推远端排除原片',
        wsMemPolicyInherit: '继承全局',
        wsMemPolicyEnabled: '开启',
        wsMemPolicyDisabled: '禁用',
        wsMemPolicyExclude: '排除',
        wsMemPolicyInclude: '包含',
        memAutoGitStatusSynced: '已自动同步推送',
        memAutoGitStatusCommitted: '已本地提交',
        memAutoGitStatusCommittedLocal: '已本地提交（未推送远端）',
        memAutoGitStatusPushFailed: '已本地提交，推送失败（下次自动重试）',
        memAutoGitStatusDirtyWriteOnly: '有未提交改动，已更新记忆未提交',
        memAutoGitStatusWriteOnly: '仅更新记忆文件',
        memAutoGitStatusDetached: '游离分支，仅更新记忆文件',
        memAutoGitStatusSkippedGitOp: '已安全跳过',
        memAutoGitStatusSkippedDirty: '有未提交改动，按策略跳过',
        memAutoGitStatusSkippedDiverged: '远端分支有分叉，已安全跳过',
        memAutoGitStatusPullFailed: '拉取失败，已安全跳过',
        memAutoGitStatusPulledNoChanges: '已拉取最新，无新增记忆变动',
        memAutoGitStatusNoChanges: '无新增变动',
        memAutoGitReasonRebase: '仓库正处于 Git 变基中',
        memAutoGitReasonMerge: '仓库正处于 Git 合并中',
        memAutoGitReasonCherryPick: '仓库正处于 Git 拣选中',
        memAutoGitReasonDirtyNoCommit: '存在未提交改动',
        memAutoGitReasonDirtySkipped: '存在未提交改动',
        memAutoGitReasonDirtyBehind: '仓内有业务改动且落后远端，已仅本地提交',
        memAutoGitReasonDirtyDiverged: '仓内有业务改动且分支分叉，已仅本地提交',
        memAutoGitReasonDiverged: '本地与远端提交分叉',
        memAutoGitReasonRebaseConflict: '自动变基存在冲突，已安全回滚还原',
        memAutoGitReasonNoUpstream: '未绑定远端分支',
        memAutoGitReasonFetchFailed: '暂时无法连上远端',
        unifiedPickerSearchPlaceholder: '搜索策略、模型档案或具体模型…',
        unifiedPickerSecStrategies: '智能 / 快捷策略',
        unifiedPickerSecProfiles: '⭐ 我的模型档案',
        unifiedPickerSecModels: '全部具体模型',
        unifiedPickerTagStrategy: '策略',
        unifiedPickerTagProfile: '档案',
        unifiedPickerProfileAsSlotHint: '将直接填入该档案当前绑定的模型',
        notifSectionTitle: '🔔 桌面通知与外部推送',
        notifSectionHint: '即使浏览器切到其他窗口也能弹出系统桌面通知并更新标签页未读角标——纯 0 消耗，绝不擅自新建 AI 对话。',
        notifPermGranted: '已授权',
        notifPermDefault: '未开启',
        notifPermDenied: '已被浏览器拦截',
        notifPermInsecureShort: '需 HTTPS / localhost',
        notifPermInsecure: '当前是普通 HTTP 内网地址（非 localhost/HTTPS），浏览器禁止网页弹系统通知。如需系统桌面弹窗请改用 HTTPS 反代或 localhost；页内浮层提醒卡、轻提示音和 Webhook 推送不受影响。',
        notifPermUnsupportedShort: '当前不支持',
        notifPermUnsupported: '当前浏览器环境不支持系统级网页通知（iPhone Safari 需先「添加到主屏幕」，或使用下方可选 Webhook）。页内浮层提醒卡仍正常工作。',
        notifPermGrantedToast: '已开启浏览器桌面通知。',
        notifPermDeniedToast: '浏览器已拦截通知权限，请在站点设置中放行（如为 Edge/Chrome 也请检查系统设置 → 通知）。',
        notifRequestPermBtn: '开启浏览器通知',
        notifTestWebBtn: '发送测试通知',
        notifTestWebOk: '测试通知已发出（页内浮层 + 系统通知）。如果 Edge/Chrome 没弹出系统横幅，请检查「系统设置 → 通知」里是否允许该浏览器显示横幅。',
        notifTriggerSound: '收到新提醒时播放一声轻提示音',
        notifTriggerDue: '到期 / 临期事项提醒（独立 0-Token 巡检）',
        notifTriggerDelegation: '异步只读调研完成提醒',
        notifTriggerWaiting: '跨项目会话「等你拍板」提醒',
        notifTriggerDone: '跨项目会话「刚跑完」提醒',
        notifWebhookToggleShow: '手机锁屏 / 外部 Webhook 推送（可选）▾',
        notifWebhookToggleHide: '收起 Webhook 设置 ▴',
        notifWebhookLabel: '外部 Webhook 锁屏推送（可选 · 零依赖）',
        notifWebhookHint: '填 1 行 URL 即可把重要提醒推到手机锁屏（自动识别 Bark / ntfy / 飞书 / 企微 / 钉钉 / 通用 JSON）。留空即关闭，自动遵守免打扰时段。',
        notifWebhookPlaceholder: 'https://api.day.app/你的BarkKey 或飞书/ntfy Webhook 地址',
        notifWebhookTestBtn: '测试推送',
        notifWebhookEmptyWarn: '请先填写 Webhook 地址。',
        notifWebhookTestOk: 'Webhook 测试推送成功（{provider}）。',
        notifWebhookTestFail: 'Webhook 测试失败：{err}',
        notifWebhookEventsLabel: '推送事件：',
        notifEventDue: '到期事项',
        notifEventDelegation: '调研完成',
        notifEventWaiting: '等你拍板',
        notifEventDone: '会话跑完',
        reminderOpenAssistantBtn: '进助理处理 →',
        reminderOpenSessionBtn: '查看会话 →',
        reminderSnoozeBtn: '推迟 1 天',
        reminderCompleteBtn: '完成',
        reminderDismissBtn: '忽略',
        reminderSnoozedToast: '已推迟到 {due}（已同步更新待办期限）。',
        reminderCompletedToast: '已标为完成并归档。',
        settingsVersionLabel: 'DSH轻舰队（Superagent Fleet）',
        wsExtraDirsChip: '+{count} 目录',
        routingRouterModeAux: '跟随 DSH 辅助模型（推荐）',
        routingRouterModeCustom: '手动指定',
        routingRouterAuxHint: '自动跟随 DSH「设置 → 模型 → 辅助模型」，开箱即用无需单独配置。',
        routingRouterAuxBadge: 'DSH 辅助模型',
        assistantHardForgetBtn: '硬遗忘与屏蔽词',
        assistantHardForgetTitle: '硬遗忘与屏蔽词安全阀',
        assistantHardForgetHint: '确定性物理清理匹配的助理记忆、成品与检索索引，并写入防复活屏蔽词。日常增改直接跟助理说话即可，此处仅作彻底遗忘与解除误忘兜底。',
        assistantHardForgetPlaceholder: '输入要彻底遗忘的关键词或短语（至少 2 字）…',
        assistantHardForgetRunBtn: '彻底遗忘',
        assistantHardForgetEmptyWarn: '请输入至少 2 个字的关键词。',
        assistantHardForgetDoneToast: '已彻底遗忘「{query}」（清理 {count} 条记录，删除 {files} 个文件）。',
        assistantHardForgetListTitle: '当前生效的遗忘屏蔽词与屏蔽会话',
        assistantHardForgetListEmpty: '当前没有生效的遗忘屏蔽项。',
        assistantHardForgetUnforgetBtn: '解除',
        assistantHardForgetUnforgotToast: '已解除该遗忘屏蔽项。',
        assistantHardForgetSessionTag: '屏蔽会话',
        dreamCustomTitle: '✨ 个人定制',
        dreamCustomViewStandardBtn: '查看标准整理规则',
        dreamCustomStandardModalTitle: '标准记忆整理规则（只读）',
        dreamCustomStandardModalHint: '这是后台记忆整理时实际使用的系统提示词，由插件内置维护；如需补充个人偏好，请在「记忆整理偏好」中编辑（随个人知识库同步，插件升级绝不覆盖）。',
        dreamCustomMemoryTitle: '记忆整理偏好',
        dreamCustomMemoryHint: '调整记什么、略什么，不影响系统升级（保存至 assistant/.memory/dream-custom.md，上限 4000 字）。',
        dreamCustomMemoryPlaceholder: '例如：财务与订阅续费类事项请优先标注到期日；日常闲聊和纯测试脚本不必记入长期知识。',
        dreamCustomAgentTitle: '自定义后台任务',
        dreamCustomAgentHint: '用自然语言写下定期交给个人助理执行的后台例行任务（保存至 assistant/.memory/dream-agent-task.md）；留空或关闭时 0 消耗不触发。',
        dreamCustomAgentPlaceholder: '例如：帮我运行本地整理脚本并汇报新增记录，或定期巡检某个目录的新笔记并汇总。',
        dreamCustomAgentScheduleLabel: '触发频次',
        dreamCustomAgentScheduleOff: '关闭',
        dreamCustomAgentScheduleNightly: '仅夜间值守',
        dreamCustomAgentScheduleEvery: '每次运行都执行',
        dreamCustomActiveBadge: '已配置',
        dreamCustomEmptyBadge: '未配置',
        dreamCustomAgentEmptyBadge: '未配置（0 消耗）',
        dreamCustomHistoryTitle: '✨ 自定义后台任务',
        dreamCustomHistoryDesc: '已拉起个人助理会话执行自定义例行任务',
        dreamCustomHistoryFailedDesc: '自定义后台任务未能启动：{err}',
        dreamCustomHistoryOpen: '查看会话',
        settingsUnsavedNotice: '有未保存的更改',
        settingsDiscardBtn: '放弃更改',
        settingsSaveAllBtn: '保存全部更改',
      },
    };

    // ---- 原生 @ 接入：Bot 提权置顶、级联展开 + 直接输入筛选、纯净规范标记 ----
    function buildBotTriggerSource() {
      const botIndex = new Map();
      const recentBotIds = [];
      let indexFetchedAt = 0;
      let indexRefresh = null;
      const INDEX_TTL_MS = 5000;
      const mentionFor = (bot) => (/\s/.test(bot.name) ? bot.id : bot.name);
      const formatCanonicalMention = (bot) => {
        const safeLabel = String(bot?.name ?? bot?.id ?? 'bot').replace(/[\[\]\r\n]+/g, ' ').trim() || bot.id;
        return `@[${safeLabel}](fleet-bot:${bot.id})`;
      };
      const recordRecentBot = (botId) => {
        if (!botId) return;
        const idx = recentBotIds.indexOf(botId);
        if (idx >= 0) recentBotIds.splice(idx, 1);
        recentBotIds.unshift(botId);
        if (recentBotIds.length > 30) recentBotIds.length = 30;
      };
      const getUniqueBots = () => {
        const seen = new Set();
        const unique = [];
        for (const bot of botIndex.values()) {
          if (!bot || seen.has(bot.id)) continue;
          seen.add(bot.id);
          unique.push(bot);
        }
        unique.sort((a, b) => {
          const ra = recentBotIds.indexOf(a.id);
          const rb = recentBotIds.indexOf(b.id);
          if (ra >= 0 && rb >= 0) return ra - rb;
          if (ra >= 0) return -1;
          if (rb >= 0) return 1;
          return String(a.name ?? '').localeCompare(String(b.name ?? ''));
        });
        return unique;
      };
      const toBotCandidate = (bot, section) => ({
        name: mentionFor(bot),
        label: bot.name,
        description: bot.description || (bot.kind === 'project' ? localeRef.t('projectBotLabel') : localeRef.t('expertBotLabel')),
        icon: 'session',
        section,
        value: JSON.stringify({
          kind: 'bot',
          id: bot.id,
          name: bot.name,
          botKind: bot.kind,
          description: bot.description ?? '',
        }),
      });
      const refreshIndex = async (signal) => {
        if (Date.now() - indexFetchedAt < INDEX_TTL_MS && indexFetchedAt > 0) return;
        if (!indexRefresh) {
          indexRefresh = (async () => {
            try {
              const result = await api('fleet-bots');
              const next = new Map();
              for (const bot of result?.bots ?? []) {
                next.set(bot.name, bot);
                next.set(bot.id, bot);
              }
              botIndex.clear();
              for (const [key, bot] of next) botIndex.set(key, bot);
              indexFetchedAt = Date.now();
            } catch { /* 面板未就绪时菜单空分组即可 */ }
          })();
        }
        await indexRefresh.finally(() => { indexRefresh = null; });
        if (signal?.aborted) return;
      };
      return {
        trigger: '@',
        name: 'fleet-bots',
        order: -10,
        showGroupTitle: false,
        lexicon() {
          if (botIndex.size === 0) return undefined;
          return getUniqueBots().map((b) => b.name).filter(Boolean);
        },
        header(_session, req) {
          const q = String(req?.query ?? '').trim().toLowerCase();
          if (q.startsWith('bot/expert/')) {
            return [
              { label: localeRef.t('atSectionBots'), value: JSON.stringify({ kind: 'root' }) },
              { label: localeRef.t('atCategoryExperts'), value: JSON.stringify({ kind: 'category', category: 'expert' }), current: true },
            ];
          }
          if (q.startsWith('bot/project/')) {
            return [
              { label: localeRef.t('atSectionBots'), value: JSON.stringify({ kind: 'root' }) },
              { label: localeRef.t('atCategoryProjects'), value: JSON.stringify({ kind: 'category', category: 'project' }), current: true },
            ];
          }
          return undefined;
        },
        async candidates(_session, { query, signal }) {
          await refreshIndex(signal);
          if (signal?.aborted) return [];
          const allBots = getUniqueBots();
          const experts = allBots.filter((b) => b.kind !== 'project');
          const projects = allBots.filter((b) => b.kind === 'project');
          const rawQ = String(query ?? '').trim();
          const lowerQ = rawQ.toLowerCase();

          // 1. 空查询 / bot/：返回两个紧凑的级联入口，不被文件和会话淹没
          if (lowerQ === '' || lowerQ === 'bot' || lowerQ === 'bot/') {
            const cats = [];
            if (experts.length > 0) {
              cats.push({
                name: 'bot/expert/',
                label: localeRef.t('atCategoryExperts'),
                description: localeRef.t('atCategoryExpertsDesc').replace('{n}', String(experts.length)),
                icon: 'folder',
                section: localeRef.t('atSectionBots'),
                drill: true,
                value: JSON.stringify({ kind: 'category', category: 'expert' }),
              });
            }
            if (projects.length > 0) {
              cats.push({
                name: 'bot/project/',
                label: localeRef.t('atCategoryProjects'),
                description: localeRef.t('atCategoryProjectsDesc').replace('{n}', String(projects.length)),
                icon: 'folder',
                section: localeRef.t('atSectionBots'),
                drill: true,
                value: JSON.stringify({ kind: 'category', category: 'project' }),
              });
            }
            return cats;
          }

          // 2. 已下钻进入分类：bot/expert/<subQ> 或 bot/project/<subQ>
          if (lowerQ.startsWith('bot/expert/') || lowerQ.startsWith('bot/project/')) {
            const isExpert = lowerQ.startsWith('bot/expert/');
            const subQ = lowerQ.slice(isExpert ? 'bot/expert/'.length : 'bot/project/'.length).trim();
            const list = isExpert ? experts : projects;
            const section = localeRef.t(isExpert ? 'atCategoryExperts' : 'atCategoryProjects');
            return list
              .filter((bot) => !subQ || `${bot.name} ${bot.id} ${bot.description ?? ''}`.toLowerCase().includes(subQ))
              .map((bot) => toBotCandidate(bot, section));
          }

          // 3. 直接输入关键词：扁平筛选全量专家与项目 Bot
          const matches = (bot) => `${bot.name} ${bot.id} ${bot.description ?? ''}`.toLowerCase().includes(lowerQ);
          return [
            ...experts.filter(matches).map((bot) => toBotCandidate(bot, localeRef.t('atCategoryExperts'))),
            ...projects.filter(matches).map((bot) => toBotCandidate(bot, localeRef.t('atCategoryProjects'))),
          ];
        },
        onPick({ candidate }) {
          let value;
          try { value = JSON.parse(candidate.value); } catch { return { text: candidate.value, continue: false }; }
          if (value.kind === 'root') {
            return { text: '@', continue: true };
          }
          if (value.kind === 'category') {
            return { text: `@bot/${value.category}/`, continue: true };
          }
          recordRecentBot(value.id);
          const canonicalRef = formatCanonicalMention(value);
          return {
            insert: {
              source: 'fleet-bots',
              ref: canonicalRef,
              label: value.name,
              appearance: 'session',
              clipboardText: `@${value.name}`,
            },
          };
        },
        codec: {
          clipboardText(ref) {
            const m = /^@\[([^\]\n]+)\]\(fleet-bot:[^)\s]+\)$/.exec(String(ref ?? ''));
            return m ? `@${m[1]}` : String(ref ?? '');
          },
          serialize(ref) {
            return Promise.resolve(String(ref ?? ''));
          },
        },
      };
    }

    return {
      inject: ['slots', 'locale', 'layout', 'uiWorkspace', 'inputTriggers'],
      apply(ctx) {
        ctx.effect(() => {
          let styleEl = null;
          if (typeof document !== 'undefined' && document.head) {
            styleEl = document.head.querySelector('style[data-fleet-style="1"]');
            if (!styleEl) {
              styleEl = document.createElement('style');
              styleEl.setAttribute('data-fleet-style', '1');
              styleEl.textContent = FLEET_CSS;
              document.head.appendChild(styleEl);
            }
          }

          ctx.locale.register('superagent-fleet', localeDictionaries);
          const t = ctx.locale.bind('superagent-fleet');
          localeRef.t = t;
          hostRef.ctx = ctx;

          const disposeSidebar = ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register({
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 90,
              label: () => t('panelLabel'),
            }, FleetIcon));
          const disposeMain = ctx.slots.inject('main', () =>
            ctx.slots.register({
              name: 'main',
              key: PANEL_ID,
              locale: 'superagent-fleet',
            }, FleetPanel));
          const disposeHeaderUtils = ctx.slots.inject('conversation.session.header.utilities', () =>
            ctx.slots.register({
              name: 'conversation.session.header.utilities',
              id: 'fleet-session-header',
              order: 20,
              locale: 'superagent-fleet',
              inject: (sessionId) => ({ currentSessionId: sessionId }),
            }, FleetSessionHeaderUtilities));
          const disposeHeroHome = ctx.slots.inject('conversation.hero.options', () =>
            ctx.slots.register({
              name: 'conversation.hero.options',
              id: 'fleet-hero-home',
              order: 90,
              locale: 'superagent-fleet',
              inject: (sessionId) => ({ currentSessionId: sessionId, hideWorkspaceBadge: true }),
            }, FleetSessionHeaderUtilities));
          const disposeWaitingDock = ctx.slots.inject('conversation.input.dock', () =>
            ctx.slots.register({
              name: 'conversation.input.dock',
              id: 'fleet-waiting',
              order: 5,
              locale: 'superagent-fleet',
              inject: (sessionId) => ({ currentSessionId: sessionId }),
            }, FleetSessionBridgeDock));
          let disposeTriggers = null;
          if (ctx.inputTriggers && typeof ctx.inputTriggers.registerSource === 'function') {
            disposeTriggers = ctx.inputTriggers.registerSource(buildBotTriggerSource());
          }
          let disposeBotUserText = null;
          try {
            const uiConv = typeof ctx.get === 'function' ? ctx.get('uiConversation') : null;
            if (uiConv?.userText && typeof uiConv.userText.register === 'function') {
              const botRule = {
                id: 'fleet-bot',
                order: 15,
                match(text, from) {
                  const wire = /@\[([^\]\n]+)\]\(fleet-bot:([A-Za-z0-9_.-]+)\)/gu;
                  wire.lastIndex = from;
                  const m = wire.exec(text);
                  if (!m) return undefined;
                  return { id: 'fleet-bot', start: m.index, end: m.index + m[0].length, data: { label: m[1], botId: m[2] } };
                },
              };
              const regRule = uiConv.userText.register(botRule);
              const BotPill = ({ node, raw }) => h('span', {
                className: 'fleet-chip',
                title: raw,
                style: { margin: '0 2px', verticalAlign: 'baseline' },
              }, `@${node?.data?.label ?? 'Bot'}`);
              const regSlot = ctx.slots.inject('conversation.user.text.node', () =>
                ctx.slots.register({ name: 'conversation.user.text.node', key: 'fleet-bot', priority: 100 }, BotPill));
              disposeBotUserText = () => {
                try { if (typeof regSlot === 'function') regSlot(); } catch {}
                try { if (typeof regRule === 'function') regRule(); } catch {}
              };
            }
          } catch { /* 宿主未暴露 uiConversation 时静默降级为纯文本 @名称 */ }

          // 打开 DSH 时默认切至 Fleet 主控台（设置页 defaultHomeScreen=false 可关闭）
          if (!bootHomeApplied && typeof fetch === 'function') {
            bootHomeApplied = true;
            api('settings')
              .then((res) => {
                if (res?.settings?.defaultHomeScreen !== false) {
                  ctx.layout?.selectPanel?.(PANEL_ID);
                }
              })
              .catch(() => {
                ctx.layout?.selectPanel?.(PANEL_ID);
              });
          }

          return () => {
            disposeHeroHome();
            disposeHeaderUtils();
            disposeWaitingDock();
            disposeMain();
            disposeSidebar();
            if (disposeTriggers) disposeTriggers();
            if (disposeBotUserText) disposeBotUserText();
            if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
            localeRef.t = (key) => key;
            hostRef.ctx = null;
          };
        });
      },
    };
  },
});
