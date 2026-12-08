var bridge=(function(){function e(e){return e}var t=globalThis.browser?.runtime?.id?globalThis.browser:globalThis.chrome,n=`-0000-1000-8000-00805f9b34fb`,r={alert_notification:6161,automation_io:6165,battery_service:6159,binary_sensor:6203,blood_pressure:6160,body_composition:6171,bond_management:6174,continuous_glucose_monitoring:6175,current_time:6149,cycling_power:6168,cycling_speed_and_cadence:6166,device_information:6154,emergency_configuration:6204,environmental_sensing:6170,fitness_machine:6182,generic_access:6144,generic_attribute:6145,glucose:6152,health_thermometer:6153,heart_rate:6157,http_proxy:6179,human_interface_device:6162,immediate_alert:6146,indoor_positioning:6177,insulin_delivery:6202,internet_protocol_support:6176,link_loss:6147,location_and_navigation:6169,mesh_provisioning:6183,mesh_proxy:6184,next_dst_change:6151,object_transfer:6181,phone_alert_status:6158,pulse_oximeter:6178,reconnection_configuration:6185,reference_time_update:6150,running_speed_and_cadence:6164,scan_parameters:6163,transport_discovery:6180,tx_power:6148,user_data:6172,weight_scale:6173};function i(e){let t=e.trim().toLowerCase();return/^[0-9a-f]{4}$/.test(t)?`0000${t}${n}`:/^[0-9a-f]{8}$/.test(t)?`${t}${n}`:t}function a(e){let t=i(e);if(t.endsWith(n)&&t.startsWith(`0000`)){let e=Number.parseInt(t.slice(4,8),16);for(let[t,n]of Object.entries(r))if(n===e)return t.replace(/_/g,` `);return`0x${t.slice(4,8).toUpperCase()}`}return t.slice(0,8)+`…`}var o=`
:host {
  all: initial;
  color-scheme: light dark;
}

dialog {
  --surface-light: #ffffff;
  --surface-dark: #1c1c1e;
  --surface-subtle-light: #f2f2f7;
  --surface-subtle-dark: #2c2c2e;
  --border-light: rgba(60, 60, 67, 0.16);
  --border-dark: rgba(235, 235, 245, 0.18);
  --text-light: #111114;
  --text-dark: #f5f5f7;
  --muted-light: #5c5c66;
  --muted-dark: #a1a1aa;
  --accent-light: #0066cc;
  --accent-dark: #409cff;
  --accent-text-light: #ffffff;
  --accent-text-dark: #001833;
  --danger-light: #c62828;
  --danger-dark: #ff6961;

  --surface: var(--surface-light);
  --surface-subtle: var(--surface-subtle-light);
  --border: var(--border-light);
  --text: var(--text-light);
  --muted: var(--muted-light);
  --accent: var(--accent-light);
  --accent-text: var(--accent-text-light);
  --danger: var(--danger-light);

  color-scheme: light dark;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
  width: min(420px, calc(100vw - 24px));
  max-height: min(560px, calc(100dvh - 32px));
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.32);
}

@media (prefers-color-scheme: dark) {
  dialog {
    --surface: var(--surface-dark);
    --surface-subtle: var(--surface-subtle-dark);
    --border: var(--border-dark);
    --text: var(--text-dark);
    --muted: var(--muted-dark);
    --accent: var(--accent-dark);
    --accent-text: var(--accent-text-dark);
    --danger: var(--danger-dark);
  }
}

@supports (color: light-dark(white, black)) {
  dialog {
    --surface: light-dark(var(--surface-light), var(--surface-dark));
    --surface-subtle: light-dark(var(--surface-subtle-light), var(--surface-subtle-dark));
    --border: light-dark(var(--border-light), var(--border-dark));
    --text: light-dark(var(--text-light), var(--text-dark));
    --muted: light-dark(var(--muted-light), var(--muted-dark));
    --accent: light-dark(var(--accent-light), var(--accent-dark));
    --accent-text: light-dark(var(--accent-text-light), var(--accent-text-dark));
    --danger: light-dark(var(--danger-light), var(--danger-dark));
  }
}

dialog[open] {
  display: flex;
  flex-direction: column;
}

dialog:modal {
  overscroll-behavior: contain;
}

dialog::backdrop {
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(4px);
  overflow: hidden;
  overscroll-behavior: contain;
}

.header {
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--border);
}

.title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
}

.brand-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--surface-subtle);
  color: var(--muted);
}

.origin {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--muted);
  word-break: break-all;
}

.scan-bar {
  padding: 8px 18px 0;
}

progress {
  width: 100%;
  height: 4px;
  accent-color: var(--accent);
}

.status-line {
  margin: 8px 18px 0;
  font-size: 12px;
  color: var(--muted);
}

.status-line.error {
  color: var(--danger);
}

.body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px 18px;
  min-height: 140px;
}

ul.device-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.device-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  padding: 10px 12px;
  min-block-size: 44px;
  border-radius: 10px;
  border: 1.5px solid var(--border);
  background: var(--surface-subtle);
  color: var(--text);
  cursor: pointer;
  font: inherit;
}

.device-btn[aria-pressed="true"] {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--surface-subtle));
}

.device-btn:focus-visible,
.action-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.device-main {
  min-width: 0;
  flex: 1;
}

.device-name {
  display: block;
  font-size: 14px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-meta {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-rssi {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  flex-shrink: 0;
}

.empty-state {
  text-align: center;
  padding: 28px 12px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 18px 16px;
  border-top: 1px solid var(--border);
}

.footer-right {
  display: flex;
  gap: 8px;
}

.action-btn {
  min-block-size: 36px;
  min-inline-size: 72px;
  padding: 6px 14px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--surface-subtle);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.action-btn.primary {
  border-color: transparent;
  background: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}

.action-btn[disabled] {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (pointer: coarse) {
  .action-btn {
    min-block-size: 44px;
    padding: 8px 16px;
  }
}
`;function s(e){switch(e){case`poweredOff`:return`Bluetooth is turned off. Enable Bluetooth in System Settings.`;case`unauthorized`:return`Bluetooth access is denied. Allow Bluetooth for PolyBLE in Settings.`;case`unsupported`:return`Bluetooth Low Energy is not supported on this device.`;default:return null}}function c(e){let t=[];return e.connectedToSystem&&t.push(`Connected`),e.serviceUuids.length>0&&t.push(e.serviceUuids.slice(0,2).map(a).join(`, `)),t.length===0&&t.push(e.id.slice(0,12)),t.join(` · `)}var l=class{callbacks;hostEl=null;dialogEl=null;originEl=null;scanBarEl=null;statusEl=null;listEl=null;emptyEl=null;pairBtn=null;activeRequestId=null;selectedDeviceId=null;lastDevices=[];closingProgrammatically=!1;constructor(e){this.callbacks=e}open(e,t){this.ensureMounted(),this.activeRequestId=e.requestId,this.selectedDeviceId=null,this.render(e,t),this.dialogEl&&!this.dialogEl.open&&this.dialogEl.showModal()}update(e,t){this.activeRequestId===e.requestId&&this.render(e,t)}close(e){e&&this.activeRequestId!==e||(this.activeRequestId=null,this.selectedDeviceId=null,this.dialogEl?.open&&(this.closingProgrammatically=!0,this.dialogEl.close(),this.closingProgrammatically=!1),this.unmount())}ensureMounted(){if(this.hostEl)return;let e=document.createElement(`div`);e.setAttribute(`data-polyble-chooser`,`true`);let t=e.attachShadow({mode:`closed`}),n=document.createElement(`style`);n.textContent=o,t.appendChild(n);let r=document.createElement(`dialog`);r.setAttribute(`aria-labelledby`,`polyble-chooser-title`),r.setAttribute(`closedby`,`any`);let i=document.createElement(`header`);i.className=`header`;let a=document.createElement(`div`);a.className=`title-row`;let s=document.createElement(`h1`);s.id=`polyble-chooser-title`,s.textContent=`Pair Bluetooth Device`;let c=document.createElement(`span`);c.className=`brand-pill`,c.textContent=`PolyBLE`,a.append(s,c);let l=document.createElement(`p`);l.className=`origin`,i.append(a,l);let u=document.createElement(`div`);u.className=`scan-bar`;let d=document.createElement(`progress`);d.setAttribute(`aria-label`,`Scanning for Bluetooth devices`),u.appendChild(d);let f=document.createElement(`p`);f.className=`status-line`,f.setAttribute(`aria-live`,`polite`);let p=document.createElement(`main`);p.className=`body`;let m=document.createElement(`ul`);m.className=`device-list`,m.setAttribute(`role`,`list`);let h=document.createElement(`div`);h.className=`empty-state`,p.append(m,h);let g=document.createElement(`footer`);g.className=`footer`;let _=document.createElement(`button`);_.type=`button`,_.className=`action-btn`,_.textContent=`Rescan`;let v=document.createElement(`div`);v.className=`footer-right`;let y=document.createElement(`button`);y.type=`button`,y.className=`action-btn`,y.textContent=`Cancel`,y.setAttribute(`autofocus`,``);let b=document.createElement(`button`);if(b.type=`button`,b.className=`action-btn primary`,b.textContent=`Pair`,b.disabled=!0,v.append(y,b),g.append(_,v),r.append(i,u,f,p,g),t.appendChild(r),!(`closedBy`in HTMLDialogElement.prototype)){let e=e=>{let t=r.getBoundingClientRect();return e.clientX<t.left||e.clientX>t.right||e.clientY<t.top||e.clientY>t.bottom},t=!1;r.addEventListener(`pointerdown`,n=>{t=e(n)}),r.addEventListener(`pointerup`,n=>{t&&e(n)&&r.close(`cancel`)})}r.addEventListener(`close`,()=>{let e=r.returnValue;if(r.returnValue=``,this.closingProgrammatically)return;let t=this.activeRequestId;this.activeRequestId=null,this.selectedDeviceId=null,this.unmount(),t&&e!==`pair`&&this.callbacks.onCancel(t)}),y.addEventListener(`click`,()=>{r.close(`cancel`)}),_.addEventListener(`click`,()=>{this.activeRequestId&&(this.selectedDeviceId=null,this.pairBtn&&(this.pairBtn.disabled=!0),this.callbacks.onRescan(this.activeRequestId))}),b.addEventListener(`click`,()=>{if(this.activeRequestId&&this.selectedDeviceId){let e=this.activeRequestId,t=this.selectedDeviceId;this.closingProgrammatically=!0,r.close(`pair`),this.closingProgrammatically=!1,this.activeRequestId=null,this.selectedDeviceId=null,this.unmount(),this.callbacks.onSelect(e,t)}}),(document.body||document.documentElement).appendChild(e),this.hostEl=e,this.dialogEl=r,this.originEl=l,this.scanBarEl=u,this.statusEl=f,this.listEl=m,this.emptyEl=h,this.pairBtn=b}render(e,t){if(!this.originEl||!this.scanBarEl||!this.statusEl||!this.listEl||!this.emptyEl||!this.pairBtn)return;this.originEl.textContent=`${e.origin} wants to pair`,this.scanBarEl.hidden=!e.scanning;let n=s(t),r=e.error??n;if(this.statusEl.className=r?`status-line error`:`status-line`,r?this.statusEl.textContent=r:e.devices.length>0?this.statusEl.textContent=`${e.devices.length} compatible ${e.devices.length===1?`device`:`devices`} found`:this.statusEl.textContent=``,this.lastDevices=e.devices,this.selectedDeviceId&&!e.devices.some(e=>e.id===this.selectedDeviceId)&&(this.selectedDeviceId=null),this.pairBtn.disabled=!this.selectedDeviceId,e.devices.length===0){if(this.listEl.replaceChildren(),this.emptyEl.hidden=!1,r)this.emptyEl.textContent=`Resolve the Bluetooth status above, then tap Rescan.`;else if(e.filteredOutCount>0){let t=e.filteredOutExamples.length>0?` (including ${e.filteredOutExamples.join(`, `)})`:``;this.emptyEl.textContent=`No devices matched filter (${e.filterSummary}) yet. Detected ${e.filteredOutCount} other nearby/connected BLE ${e.filteredOutCount===1?`device`:`devices`}${t}.`}else this.emptyEl.textContent=e.scanning?`Searching for nearby Bluetooth Low Energy devices… Make sure your device is powered on and nearby.`:`No matching devices found.`;return}this.emptyEl.hidden=!0;let i=[];for(let t of e.devices){let e=document.createElement(`li`),n=document.createElement(`button`);n.type=`button`,n.className=`device-btn`;let r=t.id===this.selectedDeviceId;n.setAttribute(`aria-pressed`,String(r));let a=document.createElement(`span`);a.className=`device-main`;let o=document.createElement(`span`);o.className=`device-name`,o.textContent=t.name||t.localName||`Unnamed Bluetooth Device`;let s=document.createElement(`span`);s.className=`device-meta`,s.textContent=c(t),a.append(o,s);let l=document.createElement(`span`);l.className=`device-rssi`,l.textContent=typeof t.rssi==`number`?`${t.rssi} dBm`:``,n.append(a,l),n.addEventListener(`click`,()=>{this.selectedDeviceId=t.id,this.pairBtn&&(this.pairBtn.disabled=!1),this.syncSelectionAttributes()}),n.addEventListener(`dblclick`,()=>{this.selectedDeviceId=t.id,this.pairBtn?.click()}),e.appendChild(n),i.push(e)}this.listEl.replaceChildren(...i)}syncSelectionAttributes(){this.listEl&&this.listEl.querySelectorAll(`.device-btn`).forEach((e,t)=>{let n=this.lastDevices[t];e.setAttribute(`aria-pressed`,String(!!(n&&n.id===this.selectedDeviceId)))})}unmount(){this.hostEl?.remove(),this.hostEl=null,this.dialogEl=null,this.originEl=null,this.scanBarEl=null,this.statusEl=null,this.listEl=null,this.emptyEl=null,this.pairBtn=null}},u=`polyble:ext->page`,d=`polyble-tab`,f=e({matches:[`<all_urls>`],runAt:`document_start`,main(){let e=()=>{let e=!1,n=()=>{e=!0};if(window.addEventListener(`polyble:ready`,n,{once:!0}),window.dispatchEvent(new Event(`polyble:probe`)),window.removeEventListener(`polyble:ready`,n),!(e||document.documentElement?.hasAttribute(`data-polyble-ready`)))try{let e=document.documentElement;if(!e)return;let n=document.createElement(`script`);n.src=t.runtime.getURL(`/content-scripts/polyfill.js`),n.async=!1,n.addEventListener(`load`,()=>n.remove()),n.addEventListener(`error`,()=>n.remove()),e.appendChild(n)}catch{}};queueMicrotask(()=>{document.documentElement?e():document.addEventListener(`readystatechange`,e,{once:!0})});let n=null,r=new Set,i=()=>{try{let e=window.location.origin;return e&&e!==`null`?e:`*`}catch{return`*`}},a=e=>{window.postMessage(e,i())},o=new l({onSelect:(e,t)=>{c({type:`chooser:select`,requestId:e,deviceId:t})},onCancel:e=>{c({type:`chooser:cancel`,requestId:e})},onRescan:e=>{c({type:`chooser:rescan`,requestId:e})}}),s=()=>{if(n)return n;let e=t.runtime.connect({name:d});return e.onMessage.addListener(e=>{let t=e;t&&typeof t==`object`&&(t.type===`rpc:response`?(r.delete(t.id),t.ok?a({channel:u,kind:`response`,id:t.id,ok:!0,result:t.result}):a({channel:u,kind:`response`,id:t.id,ok:!1,error:t.error})):t.type===`event`?a({channel:u,kind:`event`,payload:t.payload}):t.type===`fallback-chooser:open`?o.open(t.chooser,t.adapterState):t.type===`fallback-chooser:update`?o.update(t.chooser,t.adapterState):t.type===`fallback-chooser:close`&&o.close(t.requestId))}),e.onDisconnect.addListener(()=>{n===e&&(n=null),o.close();for(let e of r)a({channel:u,kind:`response`,id:e,ok:!1,error:{name:`NetworkError`,message:`Disconnected from PolyBLE background extension.`}});r.clear()}),n=e,e},c=e=>{try{s().postMessage(e)}catch(t){n=null,e.type===`rpc`&&(r.delete(e.id),a({channel:u,kind:`response`,id:e.id,ok:!1,error:{name:`NetworkError`,message:t instanceof Error?t.message:`Failed to reach PolyBLE extension background.`}}))}};window.addEventListener(`message`,e=>{if(e.source!==window)return;let t=e.data;if(!t||t.channel!==`polyble:page->ext`)return;r.add(t.id);let n=window.location.origin&&window.location.origin!==`null`?window.location.origin:window.location.href;c({type:`rpc`,id:t.id,origin:n,payload:t.payload})})}}),p={debug:(...e)=>([...e],void 0),log:(...e)=>([...e],void 0),warn:(...e)=>([...e],void 0),error:(...e)=>([...e],void 0)},m=class e extends Event{static EVENT_NAME=h(`wxt:locationchange`);constructor(t,n){super(e.EVENT_NAME,{}),this.newUrl=t,this.oldUrl=n}};function h(e){return`${t?.runtime?.id}:bridge:${e}`}var g=typeof globalThis.navigation?.addEventListener==`function`;function _(e){let t,n=!1;return{run(){n||(n=!0,t=new URL(location.href),g?globalThis.navigation.addEventListener(`navigate`,e=>{let n=new URL(e.destination.url);n.href!==t.href&&(window.dispatchEvent(new m(n,t)),t=n)},{signal:e.signal}):e.setInterval(()=>{let e=new URL(location.href);e.href!==t.href&&(window.dispatchEvent(new m(e,t)),t=e)},1e3))}}}var v=class e{static SCRIPT_STARTED_MESSAGE_TYPE=h(`wxt:content-script-started`);id;abortController;locationWatcher=_(this);constructor(e,t){this.contentScriptName=e,this.options=t,this.id=Math.random().toString(36).slice(2),this.abortController=new AbortController,this.stopOldScripts(),this.listenForNewerScripts()}get signal(){return this.abortController.signal}abort(e){return this.abortController.abort(e)}get isInvalid(){return t.runtime?.id??this.notifyInvalidated(),this.signal.aborted}get isValid(){return!this.isInvalid}onInvalidated(e){return this.signal.addEventListener(`abort`,e),()=>this.signal.removeEventListener(`abort`,e)}block(){return new Promise(()=>{})}setInterval(e,t){let n=setInterval(()=>{this.isValid&&e()},t);return this.onInvalidated(()=>clearInterval(n)),n}setTimeout(e,t){let n=setTimeout(()=>{this.isValid&&e()},t);return this.onInvalidated(()=>clearTimeout(n)),n}requestAnimationFrame(e){let t=requestAnimationFrame((...t)=>{this.isValid&&e(...t)});return this.onInvalidated(()=>cancelAnimationFrame(t)),t}requestIdleCallback(e,t){let n=requestIdleCallback((...t)=>{this.signal.aborted||e(...t)},t);return this.onInvalidated(()=>cancelIdleCallback(n)),n}addEventListener(e,t,n,r){t===`wxt:locationchange`&&this.isValid&&this.locationWatcher.run(),e.addEventListener?.(t.startsWith(`wxt:`)?h(t):t,n,{...r,signal:this.signal})}notifyInvalidated(){this.abort(`Content script context invalidated`),p.debug(`Content script "${this.contentScriptName}" context invalidated`)}stopOldScripts(){document.dispatchEvent(new CustomEvent(e.SCRIPT_STARTED_MESSAGE_TYPE,{detail:{contentScriptName:this.contentScriptName,messageId:this.id}})),this.options?.noScriptStartedPostMessage||window.postMessage({type:e.SCRIPT_STARTED_MESSAGE_TYPE,contentScriptName:this.contentScriptName,messageId:this.id},`*`)}verifyScriptStartedEvent(e){let t=e.detail?.contentScriptName===this.contentScriptName,n=e.detail?.messageId===this.id;return t&&!n}listenForNewerScripts(){let t=e=>{e instanceof CustomEvent&&this.verifyScriptStartedEvent(e)&&this.notifyInvalidated()};document.addEventListener(e.SCRIPT_STARTED_MESSAGE_TYPE,t),this.onInvalidated(()=>document.removeEventListener(e.SCRIPT_STARTED_MESSAGE_TYPE,t))}};function y(){globalThis.__EXTPORT__={extensionId:`ext_v8bCQ49BbFc6xz2ELcWB`}}function b(){y()}var x={debug:(...e)=>([...e],void 0),log:(...e)=>([...e],void 0),warn:(...e)=>([...e],void 0),error:(...e)=>([...e],void 0)};return(async()=>{try{b();let{main:e,...t}=f;return await e(new v(`bridge`,t))}catch(e){throw x.error(`The content script "bridge" crashed on startup!`,e),e}})()})();
bridge;