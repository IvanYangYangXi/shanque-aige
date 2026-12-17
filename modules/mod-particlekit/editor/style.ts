export const style=`
:host{display:block;height:100%;min-height:0;container-type:inline-size;overflow:auto;background:#0d1118;color:#e1e7ef;--sub:#909eb2;--edge:#293345;--a:#70e8d8;--warm:#ffc481;font:13px/1.5 "Segoe UI","Microsoft YaHei UI",sans-serif;color-scheme:dark}
*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:#394557 transparent}
button,input,select{background:#1a2330;color:inherit;border:1px solid #303e52;border-radius:5px;font:inherit;padding:6px 9px;min-width:0}
button,select,input[type=checkbox],input[type=color],input[type=range]{cursor:pointer}
button{display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;line-height:1.45}
button:hover:not(:disabled),select:hover,input:hover{border-color:#647894}
button:disabled{opacity:.32;cursor:default}
:focus-visible{outline:2px solid var(--a);outline-offset:1px}
button.primary{color:#0e292b;background:var(--a);border-color:transparent;font-weight:600}
button.primary:hover{background:#9ef7e8}button.flat{background:transparent;border-color:transparent;color:#afbdcf}
button.flat:hover{color:var(--a);background:#202e3e}
button[aria-pressed=true]{color:var(--a);background:#153435;border-color:#2c6767}
svg{width:16px;height:16px;flex:none;stroke:currentColor;stroke-width:1.65;fill:none;stroke-linecap:round;stroke-linejoin:round}
small,.muted{color:var(--sub);font-size:11px}
b,strong{font-weight:600}input[type=range],input[type=checkbox]{accent-color:var(--a);padding:0;margin:0}
input[type=range]{width:100%;height:17px}input[type=checkbox]{width:14px;height:14px;flex:none}
input[type=color]{height:27px;padding:2px;width:100%}
.row{display:flex;gap:7px;align-items:center}.grow{flex:1;min-width:0}
.desk{display:grid;grid-template-rows:auto 1fr auto;min-height:600px;height:100%}
header,footer{padding:12px 16px;background:#111822;display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--edge)}
header .brand{display:flex;align-items:center;gap:9px;font:600 17px "Segoe UI",sans-serif;letter-spacing:.2px;margin-right:15px}
.brand svg{color:var(--a);width:28px;height:28px}.brand small{padding-left:8px;letter-spacing:2px;font-weight:400}
header select{min-width:125px}header button{height:32px}footer{padding:6px 15px;min-height:32px;color:#91a3b9;font-size:11px;border-bottom:0;border-top:1px solid var(--edge)}
footer output{color:var(--warm);overflow-wrap:anywhere}
main{display:grid;grid-template-columns:228px minmax(240px,1fr) 334px;overflow:hidden}
aside,.column{overflow:auto;min-height:0;background:#121922}aside{border-right:1px solid var(--edge)}.column{border-left:1px solid var(--edge)}
.block{padding:15px 14px;border-bottom:1px solid var(--edge)}
.block>input,.block>select{width:100%}.block>.row+.row,.block>input+.row{margin-top:9px}
h2{margin:0 0 12px;font-size:13px;display:flex;align-items:center;justify-content:space-between;gap:8px}
h2 small, .mono{font:11px Consolas,monospace;letter-spacing:.4px}
label{display:block;color:#a6b4c6;font-size:12px}label input:not([type=checkbox]){width:100%;margin-top:4px;color:#e1e7ef}
.row>label{min-width:0;flex:1}
.emit{padding:9px 8px;display:flex;align-items:center;gap:8px;margin-top:5px;background:#192230;border:1px solid transparent;border-radius:5px}
.emit.selected{background:#172f35;border-color:#306964}
.emit i{display:block;width:8px;height:8px;flex:none;background:var(--dot);box-shadow:0 0 7px var(--dot);border-radius:50%}
.emit button{padding:0;border:0;text-align:left;background:transparent;display:block;overflow:hidden;text-overflow:ellipsis}
.emit small{display:block;margin-top:3px;font:11px Consolas,monospace}
.emit.selected button{color:var(--a)}
.budget{display:block;background:#263142;height:4px;border-radius:3px;overflow:hidden;margin-top:10px}
.budget i{display:block;background:var(--a);height:100%}.big{font:23px Consolas,monospace}.warn{color:#ffa679}
.stage{display:grid;grid-template-rows:minmax(260px,1fr) auto;min-width:0;min-height:0}
.view{position:relative;overflow:hidden}.view canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab}
canvas:active{cursor:grabbing}.hud{position:absolute;top:15px;left:16px;right:16px;display:flex;align-items:center;gap:5px;pointer-events:none}
.hud span{font:11px Consolas,monospace;letter-spacing:1.1px;color:#a5bacd}
.hud button{pointer-events:auto;background:#111b29d9;font-size:12px;padding:5px 8px}
.hud button[aria-pressed=true]{background:#123436dd}
.legend{position:absolute;right:15px;bottom:25px;font-size:11px;color:#93a4ba;pointer-events:none}
.transport{background:#101722;padding:12px 16px 14px;border-top:1px solid var(--edge)}
.transport .row{flex-wrap:wrap}.transport select{padding:5px}.transport .mono{color:#b9cede}
.transport input{margin:11px 0 0}.ticks{display:flex;justify-content:space-between;font:10px Consolas,monospace;color:var(--sub)}
.column .block{padding:13px 14px}.stageHead{display:flex;align-items:center;gap:8px;min-height:34px;padding:4px 1px;color:#a5b5c8;margin:7px 0 1px}
.stageHead:first-child{margin-top:0}.stageHead .tag{font:11px Consolas,monospace;color:var(--tint)}
.stageHead b{color:var(--tint);font-size:12px}
.stageHead button{font-size:17px;padding:0;width:25px;height:23px}
.mod{margin-bottom:4px;background:#192331;border-radius:4px;border-left:2px solid var(--tint);overflow:hidden}
.mod.off{border-left-color:#404c5c}.off .name{opacity:.55;text-decoration:line-through}
.mod .row{gap:2px;padding:3px 5px 3px 9px}
.mod .row button{padding:3px 4px;border:0;background:none;font-size:12px}.mod .row button:hover{background:#314355}
.mod .row .name{justify-content:start;text-align:left;padding-left:6px}
.mod .row svg{width:13px;height:13px}.mod .row button:not(.name){color:#95a7be}
.params{padding:5px 10px 12px;background:#151e2a}
.params small{display:block;margin:1px 0 8px;line-height:1.6}
.param{display:grid;grid-template-columns:86px 1fr 72px;gap:8px;align-items:center;margin-top:6px;font-size:12px}
.param input[type=number]{padding:4px 3px 4px 6px;font:12px Consolas,monospace;width:100%}
.param select{grid-column:span 2;padding:4px 6px}
.param code{font-size:11px;color:#bfd2e8}
.catalog{border:1px solid #385767;border-radius:5px;padding:4px;background:#0e1821;margin:4px 0}
.catalog button{width:100%;display:block;text-align:left;white-space:normal;padding:6px 8px}.catalog small{display:block}
@container(max-width:1060px){main{grid-template-columns:195px minmax(235px,1fr) 301px}.block,.column .block{padding:11px 9px}.brand small, .legend{display:none}.hud{left:10px;right:10px}.hud button{padding:5px}.hud .mono{font-size:10px}.param{grid-template-columns:80px 1fr 64px}}
@container(max-width:810px){.desk{height:auto;min-height:0}main{overflow:visible;grid-template-columns:minmax(165px,34%) minmax(284px,1fr)}.stage{grid-row:1;grid-column:1/-1;height:clamp(335px,62vh,560px)}aside,.column{overflow:visible}header{padding:9px}.brand small{display:none}}
@container(max-width:480px){main{display:flex;flex-direction:column}.stage{order:-1;flex:none}.hud span,.legend{display:none}.brand{width:100%}header .grow{display:none}.column,aside{border:0}.block,.column .block{padding:12px}.param{grid-template-columns:74px minmax(40px,1fr) 70px}.desk{min-width:265px}}
`;
