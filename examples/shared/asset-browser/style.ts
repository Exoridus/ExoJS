/** Scoped to the standalone tool document. The Playground and Studio own their own chrome. */
export const browserStyle = `
:root{
 color-scheme:dark;--base:var(--color-bg,#101318);--panel:var(--color-surface,#171b22);--line:var(--color-control,#2b3039);--ink:var(--color-text,#edf1f7);--mute:var(--color-text-muted,#a5afbf);
 --accent:var(--color-accent,#7be0cd);--left:276px;--right:304px;--bar:60px;
 font:14px/1.45 system-ui,sans-serif;color:var(--ink)
}
*{box-sizing:border-box}
button,input,select,.ab-actions a{font:inherit;color:inherit;background:var(--panel);border:1px solid var(--line);border-radius:0;padding:7px 10px;min-height:34px}
button,select{cursor:pointer}
a{color:var(--accent);text-underline-offset:3px}
button:hover,.ab-actions a:hover,select:hover{background:var(--color-surface-2,#242b33);border-color:var(--color-control,#526272)}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
h2{font-size:20px;line-height:1.3;letter-spacing:-.025em;font-weight:600;margin:0}
small{display:block;color:var(--mute);font-size:12px;font-weight:400;letter-spacing:normal;font-variant-numeric:tabular-nums}
.ab-side,.ab-inspector,.ab-bar,.ab-code,.ab-mobile{position:fixed;z-index:5;display:flex;background:var(--base);scrollbar-width:thin;scrollbar-color:var(--color-control,#39424f) transparent}
.ab-side,.ab-inspector{top:0;bottom:0;flex-direction:column;gap:16px;padding:20px 16px;overflow:auto;overscroll-behavior:contain}
.ab-side{left:0;width:var(--left);border-right:1px solid var(--line);gap:10px}
.ab-inspector{right:0;width:var(--right);border-left:1px solid var(--line)}
.ab-side h2{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px}
.ab-side input,.ab-side select{width:100%;min-height:38px;padding-inline:12px}
.ab-side input::placeholder{color:var(--mute)}
.ab-side select{font-size:13px;color:var(--color-text-muted,#c5cdd7)}
.ab-types{display:grid;grid-template-columns:1fr 1fr;gap:2px;border-bottom:1px solid var(--line);padding-bottom:12px}
.ab-types button{border:0;background:transparent;text-align:left;white-space:nowrap;font-size:12px;padding:5px 8px;min-height:30px;color:var(--mute)}
.ab-types button:hover{background:var(--panel);color:var(--ink)}
.ab-types button[aria-pressed=true]{color:var(--accent);background:var(--color-here-wash,#17332f)}
.ab-side [role=status]:empty{display:none}
.ab-side [role=status]{color:var(--mute);padding:10px}
.ab-side ul{flex:1 0 160px;overflow:auto;list-style:none;padding:0 3px;margin:0 -4px;scrollbar-width:thin}
.ab-side li{margin-block:3px}
.ab-side li button{display:flex;gap:11px;width:100%;text-align:left;border-color:transparent;background:transparent;align-items:center;padding:7px;font-size:14px;font-weight:520}
.ab-side li button:hover{background:var(--color-surface-2,#1e232c)}
.ab-side li button[aria-current=true]{border-color:var(--color-here,#355c59);background:var(--color-here-wash,#192e2e)}
.ab-side li button[aria-current=true] small{color:var(--accent)}
.ab-side li button span+span{overflow-wrap:anywhere}
.ab-thumb{display:grid;place-items:center;overflow:hidden;flex:0 0 44px;height:44px;background:var(--color-surface-2,#232b35);color:var(--color-text-muted,#a7c3d6);border-radius:0;font:11px ui-monospace,monospace}
.ab-thumb img{width:100%;height:44px;object-fit:contain}
.ab-actions,.ab-bar,.ab-step,.ab-mobile{gap:7px;align-items:center}
.ab-actions{display:flex;flex-wrap:wrap}
.ab-actions a{font-size:13px;text-decoration:none;text-align:center;flex:1;color:var(--ink)}
.ab-actions a:first-child{background:var(--color-action,#ffc21c);border-color:var(--color-action-edge,transparent);color:var(--color-action-contrast,#241a3d);font-weight:650}
.ab-actions a:first-child:hover{background:color-mix(in srgb,var(--color-action,#ffc21c) 86%,white)}
.ab-fields{border-radius:0!important;color:var(--ink)!important;width:100%!important;transform:none!important;padding:0!important;border:none!important;background:transparent!important;max-height:none!important;overflow:visible!important;display:flex;flex-wrap:wrap;gap:7px;font:13px system-ui,sans-serif!important}
.ab-fields>strong{color:var(--ink)!important;flex-basis:100%;font-size:15px!important;font-weight:550;margin-bottom:3px!important}
.ab-fields>div:not([hidden]){flex:1 0 100%;min-width:0;margin:0!important;min-height:33px}
.ab-fields span,.ab-bar span{min-width:0!important;font-family:inherit!important;color:var(--color-text-muted,#cbd2de)!important;font-size:13px!important;overflow-wrap:anywhere}
.ab-fields>div>span:first-child{flex-basis:80px!important;min-width:80px!important}
.ab-fields input+span{flex:0 0 38px!important;min-width:38px!important;text-align:right}
.ab-fields span:last-child{color:var(--accent)!important;font-variant-numeric:tabular-nums}
.ab-fields input,.ab-bar input{padding:0;accent-color:var(--accent)!important;width:60px;min-width:0}
.ab-fields button,.ab-bar button,.ab-code button,.ab-mobile button{border:1px solid var(--line)!important;color:var(--ink)!important;font:500 13px system-ui,sans-serif!important;border-radius:0!important;padding:6px 10px!important;background:var(--panel)!important;margin:0!important}
.ab-fields button[aria-pressed=true]{color:var(--accent)!important;background:var(--color-here-wash,#16332f)!important}
.ab-fields button:hover,.ab-bar button:hover,.ab-code button:hover,.ab-mobile button:hover{border-color:var(--accent)!important}
.ab-fields>button{flex:1 0 auto;width:auto!important}
.ab-fields>div>button{min-width:30px}
.ab-inspector details,.ab-credit,.ab-fields{border-top:1px solid var(--line)!important;padding-top:16px!important}
.ab-inspector details{font-size:13px;color:var(--mute)}
.ab-inspector summary{cursor:pointer;color:var(--ink);font-weight:500}
.ab-inspector dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 14px;margin:12px 0 0;line-height:1.4;font-variant-numeric:tabular-nums}
.ab-inspector dd,.ab-inspector li{overflow-wrap:anywhere}
.ab-credit{font-size:13px;color:var(--mute);overflow-wrap:anywhere;line-height:1.55}
.ab-credit p{margin:5px 0}
.ab-credit a{display:block}
.ab-credit a+a{margin-top:8px}
.ab-bar{inset:auto var(--right) 0 var(--left);height:var(--bar);padding:8px 14px;overflow:auto;border-top:1px solid var(--line);font-size:13px;white-space:nowrap}
.ab-step{display:flex;margin-right:auto}
.ab-hint{margin-inline:8px}
.ab-mobile{display:none}
.ab-status{position:fixed;z-index:2;top:48%;left:var(--left);right:var(--right);text-align:center;padding:20px;color:var(--ink);pointer-events:none}
.ab-status button{pointer-events:auto}
.ab-status:empty{display:none}
.ab-code{flex-direction:column;inset:auto calc(var(--right) + 10px) 10px calc(var(--left) + 10px);max-height:85%;border:1px solid var(--color-control,#49515d);border-radius:0;z-index:9;box-shadow:0 12px 40px #0006}
@media(min-width:1650px){:root{--left:300px;--right:326px}}
@media(max-width:1039px){
 :root{--left:0px;--right:0px}
 .ab-side,.ab-inspector{display:none;width:min(320px,100%);bottom:var(--bar);padding:14px 18px;z-index:7;box-shadow:0 5px 26px #0006}
 .ab-side.open,.ab-inspector.open{display:flex}
 .ab-mobile{display:flex;bottom:0;left:0;height:var(--bar);padding:7px;border-top:1px solid var(--line);width:164px}
 .ab-mobile button[aria-expanded=true]{color:var(--accent)!important}
 .ab-bar{left:164px;padding:7px;gap:5px}
 .ab-bar .ab-hint{display:none}
 .ab-fields button,.ab-mobile button,.ab-bar button{min-height:42px}
 .ab-side button{min-height:38px}
 .ab-types{grid-template-columns:1fr 1fr}
 .ab-code{max-height:95%}
}
@media(max-height:550px){
 .ab-types{grid-template-columns:repeat(2,1fr);display:flex;flex-wrap:wrap}
 .ab-types button{min-height:30px}
 .ab-side ul{flex-basis:160px}
}
`;
