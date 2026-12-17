export const css = `.farm{position:absolute;inset:0;z-index:12;pointer-events:none;color:#593d2c;font:600 14px/1.45 "Microsoft YaHei",system-ui,sans-serif;container-type:size;--paper:#fff9eaf5;--edge:2px solid #fff;--shadow:0 4px 14px #54331829;--mint:#319889;--sand:#e3d1ae}
.farm *{box-sizing:border-box}
.farm [hidden]{display:none!important}
.farm :is(button,input){font:inherit;color:inherit;pointer-events:auto}
.farm button{touch-action:manipulation;cursor:pointer;border:var(--edge);border-radius:13px;padding:7px 12px;background:var(--paper);box-shadow:var(--shadow);font-weight:750;transition:filter .15s,transform .15s}
.farm button:hover{filter:brightness(1.06);transform:translateY(-2px)}
.farm button:active{transform:translateY(1px)}
.farm button:disabled{cursor:default;filter:saturate(.45);opacity:.54;transform:none}
.farm button:focus-visible,.farm input:focus{outline:3px solid #e9a839;outline-offset:2px}
.farm .shade,.farm .sky{position:absolute;inset:0;pointer-events:auto;display:flex;align-items:center;justify-content:center;background:#382e234d;backdrop-filter:blur(3px);padding:12px}
.farm .sky{background:linear-gradient(155deg,#8bd3ed,#aee3d3 53%,#d5f3b7);overflow:auto;touch-action:pan-y;backdrop-filter:none}
.farm .card{background:#fcf6e9;box-shadow:0 14px 42px #51452c36;border:4px solid #fffefa;border-radius:25px;padding:22px;width:min(572px,96%);max-height:96%;overflow:auto;touch-action:pan-y;overscroll-behavior:contain}
.farm .login{width:364px;max-width:100%;max-height:none;margin:auto;padding:23px 22px;text-align:center}
.farm h2{font-size:21px;margin:0;letter-spacing:-.5px;display:flex;gap:8px;align-items:center;justify-content:center}
.farm p{font-size:12px;color:#856b54;font-weight:500;margin:6px 0 16px;line-height:1.6}
.farm .tabs{display:flex;gap:8px;margin:14px 0}
.farm .tabs button{flex:1;background:#fff;border:2px solid #ddcda9;box-shadow:none;padding:9px 3px}
.farm button.green,.farm .tabs .active{background:#69b443;border-color:#508b2f;color:white}
.farm label{display:block;text-align:left;font-size:13px;margin:10px 0}
.farm input{display:block;width:100%;border:2px solid #ddcda9;border-radius:13px;background:white;padding:11px 12px;margin-top:4px;font-size:14px;font-weight:400;user-select:text}
.farm button.enter{width:100%;padding:11px 5px;box-shadow:0 3px #508b2f;font-size:16px;margin:5px 0 7px}
.farm button.link{background:none;border:0;box-shadow:none;color:#548134;text-decoration:underline;font-size:12px;padding:8px}
.farm .legal{font-size:11px;margin:10px 0 0}
.farm .error{font-size:12px;min-height:19px;color:#b45037}
.farm .tl,.farm .tr,.farm .actions,.farm .tools,.farm .go,.farm .stick,.farm .toast{position:absolute}
.farm .tl{left:max(10px,env(safe-area-inset-left));top:max(10px,env(safe-area-inset-top))}
.farm .tr{right:max(10px,env(safe-area-inset-right));top:max(10px,env(safe-area-inset-top));text-align:right}
.farm .row{display:flex;gap:6px;align-items:center}
.farm .pill,.farm .guide,.farm .date,.farm .tools,.farm .toast{border:var(--edge);background:var(--paper);box-shadow:var(--shadow);border-radius:16px}
.farm .pill{padding:5px 10px;display:flex;align-items:center;gap:5px;height:33px}
.farm .money{background:#925a34;color:#ffe39a;border-color:#744227}
.farm .stars{background:#e1f4ff;color:#3378a6}
.farm .bar{width:76px;background:#e3d9bc;border-radius:12px;overflow:hidden}
.farm .bar i{display:block;height:11px;background:linear-gradient(90deg,#68bf30,#9dde47);border-radius:12px}
.farm .guide{width:max-content;margin-top:7px;padding:9px 11px;font-size:12px;line-height:1.8}
.farm .guide button{padding:1px 10px;border:0;background:var(--mint);color:white;font-size:12px;box-shadow:none}
.farm .done{color:#548437;text-decoration:line-through}
.farm .date{display:inline-block;min-width:128px;overflow:hidden;text-align:center;padding-bottom:5px}
.farm .date b{display:block;background:#ec858e;color:white;font-size:12px;padding:2px 7px}
.farm .date strong{font-size:16px}.farm .date small{display:block;color:#90684e}
.farm .tr button{font-size:12px;padding:6px 9px;max-width:130px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.farm .actions{right:max(12px,env(safe-area-inset-right));bottom:calc(10% + 90px)}
.farm .actions button{border-color:#f5dfb9;background:linear-gradient(#bd8652,#945831);color:white;font-size:13px}
.farm .actions button:last-child{background:linear-gradient(#77b1eb,#3c7ac3)}
.farm .go{bottom:10%;right:max(13px,env(safe-area-inset-right));width:80px;height:80px;border:3px solid white;border-radius:50%;background:radial-gradient(at 40% 28%,#9cde56,#4c992a);color:white;touch-action:none;font-size:12px}
.farm .go span{display:block;font-size:23px}
.farm .stick{bottom:10%;left:max(13px,env(safe-area-inset-left));pointer-events:auto;width:108px;height:108px;display:grid;place-items:center;border:2px solid #ffffffa6;background:#fff8e345;border-radius:50%;box-shadow:var(--shadow);touch-action:none}
.farm .stick i{border:var(--edge);border-radius:50%;width:44px;height:44px;background:radial-gradient(at 30% 20%,#fff8e9,#e0c296);box-shadow:0 4px 11px #552b1740}
.farm .stick small{position:absolute;top:102%;color:white;text-shadow:0 1px 4px #674e2a}
.farm .tools,.farm .toast{bottom:max(10px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);padding:6px;background:#ecddc4d9}
.farm .tools button{position:relative;padding:3px;width:53px;height:54px;font-size:11px;background:#ffffff4d;box-shadow:none;white-space:nowrap}
.farm .tools button.selected{background:#fffae0;border-color:#ef9e1d;transform:translateY(-4px);box-shadow:0 3px 5px #d4933752}
.farm .tools span{display:block;font-size:21px}
.farm .tools i{position:absolute;right:-4px;top:-5px;border-radius:12px;color:white;background:#523522;font:700 10px/16px system-ui;padding:0 6px}
.farm .toast{bottom:24%;padding:6px 15px;background:#503823dc;color:white;font-size:13px;border:1px solid #fff9;text-align:center;max-width:80%;width:max-content;z-index:30}
.farm .title,.farm .item{display:flex;justify-content:space-between;align-items:center;gap:9px}
.farm .title{font-size:18px;font-weight:800}
.farm .title button{padding:3px 9px;box-shadow:none;border:0;background:#f1e4cd}
.farm .summary{padding:8px;background:#f0e3cb;border-radius:10px;text-align:center;font-size:13px}
.farm .item{border-bottom:1px dashed #d8c49e;padding:12px 0;font-size:14px}
.farm .item small{display:block;color:#8c7155;font-size:12px;font-weight:500;margin-top:3px}
.farm .item button{flex:none;box-shadow:none;padding:8px;font-size:13px}
.farm .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.farm .stats div{text-align:center;color:#987955;font-size:12px;border-radius:10px;background:#f4e8ce;padding:8px}
.farm .stats b{display:block;color:#704728;font-size:17px}
.farm .records{padding:4px 0 12px;line-height:1.8;font-size:13px;max-height:28cqh;overflow:auto;color:#88684d;font-weight:500}
.farm .sync{display:block;color:#5e714b;font-size:11px;margin:4px 0;text-shadow:0 1px 2px #fff}
.farm .rain{position:absolute;inset:-50%;background:repeating-linear-gradient(103deg,transparent 0 19px,#fff6 20px 21px,transparent 22px 53px);mask-image:repeating-linear-gradient(0deg,#000 0 15px,transparent 15px 90px);opacity:.52;animation:drizzle .6s infinite linear}
@keyframes drizzle{to{transform:translate(-20px,90px)}}
@container (max-height:560px){.farm .guide{font-size:10px}.farm .stick{width:82px;height:82px;bottom:14%}.farm .tr,.farm .tl{zoom:.88}.farm .actions{bottom:107px;right:12px}.farm .go{width:66px;height:66px;bottom:22px}.farm .tools{zoom:.87}.farm .toast{bottom:46%}}
@container (max-width:700px){.farm .pill{font-size:12px;padding:3px 6px;height:29px}.farm .bar{width:48px}.farm .guide{font-size:10px;padding:5px 8px}.farm .date{min-width:100px}.farm .tr .row{flex-direction:column;align-items:flex-end;gap:4px}.farm .tr button{padding:5px}.farm .actions{bottom:188px;right:12px;gap:4px}.farm .actions button{font-size:11px;padding:7px}.farm .stick{width:89px;height:89px;bottom:89px}.farm .go{bottom:89px;width:72px;height:72px}.farm .tools{gap:3px;padding:4px}.farm .tools button{width:min(14.3cqw,50px);height:51px}.farm .toast{bottom:39%}.farm .card{padding:16px}.farm .title{font-size:16px}.farm .item,.farm .summary{font-size:12px}}
@container (max-height:490px) and (max-width:700px){.farm .actions{bottom:93px;right:12px}.farm .go,.farm .stick{bottom:12px}.farm .tr .row{flex-direction:row}.farm .guide div{display:none}}
`;
