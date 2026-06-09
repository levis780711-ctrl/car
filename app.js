// Configuration
const LIFF_ID = '2007253932-YOi15P5M';
const GAS_API_URL = 'https://script.google.com/macros/s/AKfycbzxjxhg4wrGh3HbtHXU79bgsSK_TUBZeL0MSkFg81U8p0f31W1D95OzJ4BqXYXH5n-4/exec';
const REWARD_TARGET = 28;
const DAILY_CAP = 2;

// Determine if we should run in Mock Mode (for local file preview or when requested via URL query)
const urlParams = new URLSearchParams(window.location.search);
const IS_MOCK_MODE = (typeof window !== 'undefined' && (location.protocol === 'file:' || urlParams.get('mock') === 'true'));

// Application State
let currentProfile = null;
let isCheckingIn = false;
let isStatusLoading = false;
let currentImageBase64 = null;
let currentImageName = '';
let currentImageSize = 0;
let todayCheckinCount = 0;
let lastTotalPoints = 0;
let isInitialProgress = true;

// Mock Database Helper Functions
function getMockData() {
  const todayStr = getTodayString();
  const mockDb = JSON.parse(localStorage.getItem('car_liff_mock_db') || '{"totalPoints": 0, "checkins": []}');
  
  // Calculate checkins today
  const todayCheckins = mockDb.checkins.filter(c => c.date === todayStr);
  return {
    totalPoints: mockDb.totalPoints,
    todayCheckinCount: todayCheckins.length,
    today: todayStr
  };
}

function saveMockCheckin(imageName, imageSize) {
  const todayStr = getTodayString();
  const mockDb = JSON.parse(localStorage.getItem('car_liff_mock_db') || '{"totalPoints": 0, "checkins": []}');
  
  mockDb.totalPoints += 1;
  mockDb.checkins.push({
    date: todayStr,
    time: new Date().toLocaleTimeString(),
    imageName: imageName,
    imageSize: imageSize
  });
  
  localStorage.setItem('car_liff_mock_db', JSON.stringify(mockDb));
  return getMockData();
}

function resetMockData() {
  localStorage.removeItem('car_liff_mock_db');
  loadStatus();
}

// Utility: Date formatter YYYY-MM-DD
function getTodayString() {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Mock/Real POST Endpoint Router
function apiPost(body) {
  if (IS_MOCK_MODE) {
    return new Promise((resolve, reject) => {
      // Simulate network latency
      setTimeout(() => {
        const mockData = getMockData();
        
        if (body.action === 'getStatus') {
          resolve({
            success: true,
            totalPoints: mockData.totalPoints,
            todayCheckinCount: mockData.todayCheckinCount,
            today: mockData.today
          });
        } else if (body.action === 'checkInWithImage') {
          if (mockData.todayCheckinCount >= DAILY_CAP) {
            resolve({
              success: false,
              message: `今日已達 ${DAILY_CAP} 錠上限，明天再來！`,
              status: mockData
            });
            return;
          }
          
          const updated = saveMockCheckin(body.imageName, body.imageSize);
          resolve({
            success: true,
            message: '打卡成功！已成功累積 1 錠 🍊',
            hint: updated.totalPoints >= REWARD_TARGET ? '恭喜您已達標早鳥進度 🎁' : '繼續保持天天補水 C！✨',
            status: updated
          });
        } else {
          reject(new Error('Unknown Action'));
        }
      }, 1000);
    });
  }

  // Real API Request to GAS Web App
  const enriched = Object.assign({}, body || {});
  if (currentProfile) {
    if (currentProfile.idToken && !enriched.idToken) enriched.idToken = currentProfile.idToken;
    if (currentProfile.userId && !enriched.userId) enriched.userId = currentProfile.userId;
    if (currentProfile.displayName && !enriched.displayName) enriched.displayName = currentProfile.displayName;
    if (currentProfile.authSource && !enriched.authSource) enriched.authSource = currentProfile.authSource;
  }

  return fetch(GAS_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(enriched)
  })
    .then(r => r.json())
    .then(res => {
      if (res && res.error === 'no_user_id') {
        throw new Error('NO_USER_ID');
      }
      if (res && res.error) throw new Error(res.error);
      return res;
    });
}

// Check expiration of the token
function decodeJwtExp(token) {
  if (!token) return 0;
  try {
    const parts = String(token).split('.');
    if (parts.length < 2) return 0;
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const payload = JSON.parse(atob(b64));
    return Number(payload.exp) || 0;
  } catch (err) {
    return 0;
  }
}

function idTokenAboutToExpire(token, marginMs) {
  const expSec = decodeJwtExp(token);
  if (!expSec) return false;
  return (expSec * 1000 - Date.now()) < marginMs;
}

function showReloginPrompt(message) {
  const liffUrl = 'https://liff.line.me/' + LIFF_ID;
  const errorEl = document.getElementById('error-msg');
  errorEl.innerHTML = `
    ${message}<br><br>
    <button type="button" class="submit-btn" onclick="location.href='${liffUrl}'">重新登入</button>
  `;
  errorEl.style.display = 'block';
}

// Primary Actions
function loadStatus() {
  if (!IS_MOCK_MODE && !currentProfile) return;

  const statusBadgeContainer = document.getElementById('statusBadgeContainer');
  statusBadgeContainer.innerHTML = '<span class="pill pill-loading"><span class="pill-spinner"></span>狀態更新中…</span>';
  
  const errorEl = document.getElementById('error-msg');
  const successEl = document.getElementById('success-msg');
  errorEl.style.display = 'none';
  successEl.style.display = 'none';
  
  setStatusLoading(true);

  apiPost({ action: 'getStatus' })
    .then(res => {
      const count = res.todayCheckinCount != null ? res.todayCheckinCount : 0;
      updateTodayCount(count);

      document.getElementById('pointInfoSection').style.display = 'block';
      document.getElementById('totalPoints').textContent = res.totalPoints;
      document.getElementById('todayDate').textContent = res.today;
      setProgress(Number(res.totalPoints) || 0);

      statusBadgeContainer.innerHTML = '';
      if (count >= DAILY_CAP) {
        statusBadgeContainer.innerHTML = `<span class="pill pill-success">✨ 今日已達 ${DAILY_CAP} 錠上限，明天再來！</span>`;
      } else if (count > 0) {
        const remaining = DAILY_CAP - count;
        statusBadgeContainer.innerHTML = `<span class="pill pill-warning">🍊 今日已打卡 ${count} 錠，還可上傳 ${remaining} 錠</span>`;
      } else {
        statusBadgeContainer.innerHTML = `<span class="pill pill-warning">⏰ 今日尚未打卡，快來上傳！</span>`;
      }
      setStatusLoading(false);
    })
    .catch(err => {
      setStatusLoading(false);
      statusBadgeContainer.innerHTML = '<span class="pill pill-error">讀取失敗</span>';
      errorEl.textContent = '讀取狀態失敗: ' + err.message + '。請重新載入頁面。';
      errorEl.style.display = 'block';
    });
}

function updateTodayCount(count) {
  todayCheckinCount = Number(count) || 0;
  document.getElementById('todayCheckinCount').textContent = todayCheckinCount + ' / ' + DAILY_CAP;
  
  const dropzone = document.getElementById('dropzone');
  const imageInput = document.getElementById('imageInput');
  const btn = document.getElementById('checkinButton');
  
  if (todayCheckinCount >= DAILY_CAP) {
    dropzone.classList.add('disabled-layer');
    imageInput.disabled = true;
    btn.disabled = true;
    btn.classList.remove('ready');
  } else {
    dropzone.classList.remove('disabled-layer');
    imageInput.disabled = false;
    if (currentImageBase64) {
      btn.disabled = false;
      btn.classList.add('ready');
    } else {
      btn.disabled = true;
      btn.classList.remove('ready');
    }
  }
}

function setProgress(points) {
  const target = REWARD_TARGET;
  const pct = Math.min(100, Math.max(0, Math.round((points / target) * 100)));

  document.getElementById('progressPoints').textContent = Math.min(points, target);
  document.getElementById('progressTarget').textContent = target;
  
  const fillEl = document.getElementById('progressFill');
  fillEl.style.width = pct + '%';
  fillEl.classList.toggle('shimmer-fast', points >= target);

  // Set milestones (14, 21, 28)
  const milestoneMarks = [14, 21, 28];
  milestoneMarks.forEach(mark => {
    const el = document.getElementById(`milestone-${mark}`);
    if (el) {
      if (points >= mark) el.classList.add('reached');
      else el.classList.remove('reached');
    }
  });

  const diff = points - lastTotalPoints;
  if (!isInitialProgress && diff > 0) {
    popPlusOne(diff);
  }
  if (!isInitialProgress && lastTotalPoints < target && points >= target) {
    triggerCelebrate();
  }
  lastTotalPoints = points;
  isInitialProgress = false;
}

function popPlusOne(n) {
  const block = document.getElementById('progressBlock');
  if (!block) return;
  const el = document.createElement('span');
  el.className = 'point-pop';
  el.textContent = `+${n} 錠 ✨`;
  block.appendChild(el);
  setTimeout(() => el.remove(), 1500);
}

function triggerCelebrate() {
  // Center overlay animation
  const overlay = document.createElement('div');
  overlay.className = 'celebrate-overlay';
  const burst = document.createElement('div');
  burst.className = 'celebrate-burst';
  burst.textContent = '🎉🎁🍊';
  overlay.appendChild(burst);
  document.body.appendChild(overlay);
  setTimeout(() => overlay.remove(), 2000);

  // Confetti particles
  const emojis = ['🍊', '✨', '🎁', '💖', '⭐', '🎈'];
  for (let i = 0; i < 30; i++) {
    const p = document.createElement('span');
    p.className = 'confetti-particle';
    p.textContent = emojis[Math.floor(Math.random() * emojis.length)];
    p.style.left = Math.random() * 100 + 'vw';
    p.style.animationDelay = (Math.random() * 0.8) + 's';
    p.style.fontSize = (16 + Math.random() * 20) + 'px';
    document.body.appendChild(p);
    setTimeout(() => p.remove(), 3000);
  }
}

function setStatusLoading(loading) {
  isStatusLoading = loading;
  const dropzone = document.getElementById('dropzone');
  const imageInput = document.getElementById('imageInput');
  if (loading) {
    dropzone.classList.add('disabled-layer');
    imageInput.disabled = true;
  } else if (todayCheckinCount < DAILY_CAP) {
    dropzone.classList.remove('disabled-layer');
    imageInput.disabled = false;
  }
}

function setLoadingState(isLoading) {
  const btn = document.getElementById('checkinButton');
  if (isLoading) {
    btn.disabled = true;
    btn.classList.remove('ready');
    btn.innerHTML = '<span class="submit-btn-spinner"></span>資料上傳中…';
  } else {
    btn.innerHTML = '確認送出';
    if (currentImageBase64 && todayCheckinCount < DAILY_CAP) {
      btn.disabled = false;
      btn.classList.add('ready');
    } else {
      btn.disabled = true;
    }
  }
}

function clearImagePreview() {
  document.getElementById('imagePreviewWrap').style.display = 'none';
  document.getElementById('imagePreview').src = '';
  document.getElementById('imageInput').value = '';
  document.getElementById('reselectLink').style.display = 'none';
  
  currentImageBase64 = null;
  currentImageName = '';
  currentImageSize = 0;
  
  const btn = document.getElementById('checkinButton');
  btn.disabled = true;
  btn.classList.remove('ready');
}

function reselectImage() {
  if (todayCheckinCount >= DAILY_CAP) {
    const errorEl = document.getElementById('error-msg');
    errorEl.textContent = `今日已達 ${DAILY_CAP} 錠上限，明天再來！`;
    errorEl.style.display = 'block';
    return;
  }
  clearImagePreview();
  document.getElementById('imageInput').click();
}

// Client-side image resizing and compression using Canvas
function compressImageToBase64(file, callback) {
  const MAX_SIZE = 1024;
  const QUALITY = 0.7;
  const reader = new FileReader();
  reader.onload = function (e) {
    const img = new Image();
    img.onload = function () {
      let w = img.width;
      let h = img.height;
      if (w > MAX_SIZE || h > MAX_SIZE) {
        if (w > h) {
          h = Math.round((h * MAX_SIZE) / w);
          w = MAX_SIZE;
        } else {
          w = Math.round((w * MAX_SIZE) / h);
          h = MAX_SIZE;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      callback(canvas.toDataURL('image/jpeg', QUALITY));
    };
    img.onerror = function () {
      callback(e.target.result); // Fallback to raw base64 if loading image fails
    };
    img.src = e.target.result;
  };
  reader.onerror = function () {
    callback(null);
  };
  reader.readAsDataURL(file);
}

function onCheckInWithImageClick() {
  if (isCheckingIn) return;
  if (!IS_MOCK_MODE && !currentProfile) {
    const errorEl = document.getElementById('error-msg');
    errorEl.textContent = '請先完成 LINE 登入。';
    errorEl.style.display = 'block';
    return;
  }
  if (isStatusLoading) {
    const errorEl = document.getElementById('error-msg');
    errorEl.textContent = '狀態更新中，請稍候。';
    errorEl.style.display = 'block';
    return;
  }
  if (todayCheckinCount >= DAILY_CAP) {
    const errorEl = document.getElementById('error-msg');
    errorEl.textContent = `今日已達 ${DAILY_CAP} 錠上限，明天再來！`;
    errorEl.style.display = 'block';
    return;
  }
  if (!currentImageBase64) {
    const errorEl = document.getElementById('error-msg');
    errorEl.textContent = '請先選擇打卡照片。';
    errorEl.style.display = 'block';
    return;
  }
  if (!IS_MOCK_MODE && idTokenAboutToExpire(currentProfile.idToken, 2 * 60 * 1000)) {
    showReloginPrompt('⚠️ 登入狀態即將過期，請點選按鈕重新登入後再上傳（照片需要重選）。');
    return;
  }

  isCheckingIn = true;
  setLoadingState(true);
  
  const errorEl = document.getElementById('error-msg');
  const successEl = document.getElementById('success-msg');
  errorEl.style.display = 'none';
  successEl.style.display = 'none';

  apiPost({
    action: 'checkInWithImage',
    imageBase64: currentImageBase64,
    imageName: currentImageName,
    imageSize: currentImageSize
  })
    .then(res => {
      isCheckingIn = false;
      setLoadingState(false);

      if (res && res.success === false) {
        errorEl.textContent = res.message;
        errorEl.style.display = 'block';
      } else {
        successEl.textContent = res.message + (res.hint ? '\n' : '') + (res.hint || '');
        successEl.style.display = 'block';
        clearImagePreview();
        
        if (res.status) {
          const s = res.status;
          const count = s.todayCheckinCount != null ? s.todayCheckinCount : 0;
          updateTodayCount(count);
          document.getElementById('totalPoints').textContent = s.totalPoints;
          document.getElementById('todayDate').textContent = s.today;
          setProgress(Number(s.totalPoints) || 0);
          
          // Re-trigger loadStatus silently to fetch clean server-side variables
          setTimeout(loadStatus, 500);
        }
      }
    })
    .catch(err => {
      isCheckingIn = false;
      setLoadingState(false);
      errorEl.textContent = '上傳打卡失敗: ' + err.message;
      errorEl.style.display = 'block';
    });
}

// Collapsible functions
function toggleSection(contentId, btnId) {
  const content = document.getElementById(contentId);
  const btn = document.getElementById(btnId);
  const isOpen = content.classList.contains('open');
  
  if (isOpen) {
    content.classList.remove('open');
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
  } else {
    content.classList.add('open');
    btn.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
  }
}

// LIFF SDK Core Initialization
const LIFF_INIT_TIMEOUT_MS = 15000;

function initLiff() {
  if (IS_MOCK_MODE) {
    currentProfile = {
      userId: 'mock-local-user',
      displayName: '測試人員 🍊 (本地測試)',
      idToken: '',
      authSource: 'mock'
    };
    document.getElementById('displayName').textContent = currentProfile.displayName;
    document.getElementById('mockControlSection').style.display = 'block';
    loadStatus();
    return;
  }

  const liffTimeout = setTimeout(() => {
    if (!currentProfile) {
      const liffUrl = 'https://liff.line.me/' + LIFF_ID;
      const statusBadgeContainer = document.getElementById('statusBadgeContainer');
      statusBadgeContainer.innerHTML = '<span class="pill pill-error">初始化逾時</span>';
      
      const errorEl = document.getElementById('error-msg');
      errorEl.innerHTML = `
        連線初始化超時。請關閉本頁面，從官方 LINE 管道重新點選進入。<br><br>
        <button type="button" class="submit-btn" onclick="location.href='${liffUrl}'">重新開啟</button>
      `;
      errorEl.style.display = 'block';
    }
  }, LIFF_INIT_TIMEOUT_MS);

  liff.init({ liffId: LIFF_ID })
    .then(() => {
      clearTimeout(liffTimeout);
      
      // Step 1: ID Token
      const rawIdToken = liff.getIDToken();
      const decoded = (typeof liff.getDecodedIDToken === 'function') ? liff.getDecodedIDToken() : null;
      if (rawIdToken && decoded && decoded.sub) {
        currentProfile = {
          userId: decoded.sub,
          displayName: decoded.name || 'LINE 朋友',
          idToken: rawIdToken,
          authSource: 'idToken'
        };
        document.getElementById('displayName').textContent = currentProfile.displayName;
        loadStatus();
        return;
      }

      // Step 2: Context resolution (OpenChat supports this)
      const ctx = (typeof liff.getContext === 'function') ? liff.getContext() : null;
      if (ctx && ctx.userId) {
        currentProfile = {
          userId: ctx.userId,
          displayName: 'LINE 朋友',
          idToken: '',
          authSource: 'context'
        };
        document.getElementById('displayName').textContent = currentProfile.displayName;
        loadStatus();
        return;
      }

      // Step 3: isLoggedIn -> Profile
      if (liff.isLoggedIn()) {
        return liff.getProfile().then(profile => {
          if (!profile || !profile.userId) throw new Error('NO_USER_ID');
          currentProfile = {
            userId: profile.userId,
            displayName: profile.displayName || 'LINE 朋友',
            idToken: '',
            authSource: 'profile'
          };
          document.getElementById('displayName').textContent = currentProfile.displayName;
          loadStatus();
        });
      }

      // Fallback: Login redirection
      liff.login({ redirectUri: location.href });
    })
    .catch(err => {
      clearTimeout(liffTimeout);
      const liffUrl = 'https://liff.line.me/' + LIFF_ID;
      const statusBadgeContainer = document.getElementById('statusBadgeContainer');
      statusBadgeContainer.innerHTML = '<span class="pill pill-error">驗證失敗</span>';
      
      const errorEl = document.getElementById('error-msg');
      if (err && err.message === 'NO_USER_ID') {
        const directUrl = location.origin + location.pathname + (location.search || '');
        errorEl.innerHTML = `
          無法取得您的 LINE 身分識別。<br><br>
          若您使用 LINE 社群 (OpenChat)，請長按下方網址，選擇「在 Safari / Chrome 瀏覽器中開啟」後進行登入。<br>
          <code style="display:block;padding:8px;background:#f1f5f9;border-radius:8px;font-size:11px;word-break:break-all;margin:10px 0;">${directUrl}</code>
          <button type="button" class="submit-btn" id="err-login-btn">使用瀏覽器登入</button>
        `;
        errorEl.style.display = 'block';
        
        document.getElementById('err-login-btn').addEventListener('click', () => {
          try { liff.logout(); } catch(e) {}
          liff.login({ redirectUri: location.href });
        });
      } else {
        errorEl.innerHTML = `
          LINE 連線失敗。請確認網路訊號，或重開 LINE 後再次嘗試。<br><br>
          <button type="button" class="submit-btn" onclick="location.href='${liffUrl}'">重新點擊開啟</button>
        `;
        errorEl.style.display = 'block';
      }
    });
}

// DOM Setup
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('checkinButton');
  const imageInput = document.getElementById('imageInput');
  const dropzone = document.getElementById('dropzone');
  
  // Drag and drop event listeners
  if (dropzone) {
    dropzone.addEventListener('click', () => {
      if (isStatusLoading || todayCheckinCount >= DAILY_CAP) return;
      imageInput.click();
    });
    
    ['dragenter', 'dragover'].forEach(eventName => {
      dropzone.addEventListener(eventName, e => {
        e.preventDefault();
        e.stopPropagation();
        if (todayCheckinCount < DAILY_CAP) {
          dropzone.classList.add('dragover');
        }
      });
    });
    
    ['dragleave', 'drop'].forEach(eventName => {
      dropzone.addEventListener(eventName, e => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
      });
    });
    
    dropzone.addEventListener('drop', e => {
      if (isStatusLoading || todayCheckinCount >= DAILY_CAP) return;
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      
      try {
        const dt = new DataTransfer();
        dt.items.add(files[0]);
        imageInput.files = dt.files;
      } catch (err) {}
      
      imageInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  // File Input Handler
  imageInput.addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    const previewWrap = document.getElementById('imagePreviewWrap');
    const previewImg = document.getElementById('imagePreview');
    const errorEl = document.getElementById('error-msg');
    
    if (!file) {
      clearImagePreview();
      return;
    }

    const MAX_SIZE = 5 * 1024 * 1024;
    if (file.size > MAX_SIZE) {
      clearImagePreview();
      errorEl.textContent = `⚠️ 檔案超過限額 5MB（目前為 ${(file.size / 1024 / 1024).toFixed(2)}MB），請上傳較小檔案。`;
      errorEl.style.display = 'block';
      return;
    }

    currentImageName = file.name || 'image.jpg';
    currentImageSize = file.size;
    errorEl.style.display = 'none';

    compressImageToBase64(file, base64 => {
      if (!base64) {
        clearImagePreview();
        errorEl.textContent = '讀取與壓縮圖片失敗，請重試或更換照片。';
        errorEl.style.display = 'block';
        return;
      }
      
      currentImageBase64 = base64;
      previewImg.src = base64;
      previewWrap.style.display = 'block';
      
      document.getElementById('reselectLink').style.display = 'block';
      
      if (todayCheckinCount < DAILY_CAP) {
        btn.disabled = false;
        btn.classList.add('ready');
      }
    });
  });

  // Start initialization
  initLiff();
});
