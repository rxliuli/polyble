function show(platform, enabled, useSettingsInsteadOfPreferences) {
  document.body.classList.add(`platform-${platform}`);

  const extPill = document.getElementById('ext-pill');
  const openPrefsBtn = document.querySelector('button.open-preferences');

  if (useSettingsInsteadOfPreferences && openPrefsBtn) {
    openPrefsBtn.textContent = 'Quit and Open Safari Settings…';
  }

  if (typeof enabled === 'boolean') {
    document.body.classList.toggle('state-on', enabled);
    document.body.classList.toggle('state-off', !enabled);
    if (extPill) {
      extPill.textContent = enabled ? 'Enabled' : 'Disabled';
      extPill.dataset.state = enabled ? 'ok' : 'warn';
    }
  } else {
    document.body.classList.remove('state-on', 'state-off');
  }
}

function updateBluetoothStatus(auth, state) {
  const pill = document.getElementById('ble-pill');
  const copy = document.getElementById('ble-copy');
  const reqBtn = document.getElementById('request-ble-btn');
  const settingsBtn = document.getElementById('open-ios-settings-btn');
  if (!pill || !copy || !reqBtn) return;

  if (auth === 'denied' || auth === 'restricted' || state === 'unauthorized') {
    pill.textContent = 'Denied';
    pill.dataset.state = 'err';
    copy.textContent =
      'Bluetooth permission is denied for PolyBLE. Enable Bluetooth access in System Settings → Privacy & Security → Bluetooth.';
    reqBtn.hidden = true;
    if (settingsBtn) settingsBtn.hidden = false;
  } else if (state === 'poweredOff') {
    pill.textContent = 'Bluetooth Off';
    pill.dataset.state = 'warn';
    copy.textContent = 'Bluetooth is currently turned off on this device. Turn on Bluetooth to connect to BLE peripherals.';
    reqBtn.hidden = true;
    if (settingsBtn) settingsBtn.hidden = true;
  } else if (auth === 'allowed' || state === 'poweredOn') {
    pill.textContent = 'Authorized';
    pill.dataset.state = 'ok';
    copy.textContent = 'Bluetooth access is granted. PolyBLE can scan and connect to BLE devices when you approve a website in Safari.';
    reqBtn.hidden = true;
    if (settingsBtn) settingsBtn.hidden = true;
  } else {
    pill.textContent = 'Permission Needed';
    pill.dataset.state = 'warn';
    reqBtn.hidden = false;
    if (settingsBtn) settingsBtn.hidden = true;
  }
}

document.getElementById('request-ble-btn')?.addEventListener('click', () => {
  webkit.messageHandlers.controller.postMessage('request-bluetooth');
});

document.getElementById('open-ios-settings-btn')?.addEventListener('click', () => {
  webkit.messageHandlers.controller.postMessage('open-settings');
});

document.querySelector('button.open-preferences')?.addEventListener('click', () => {
  webkit.messageHandlers.controller.postMessage('open-preferences');
});

document.getElementById('github-link')?.addEventListener('click', (event) => {
  event.preventDefault();
  webkit.messageHandlers.controller.postMessage('open-github');
});
