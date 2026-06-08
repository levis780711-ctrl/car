/**
 * ==============================================================================
 *  白皙加橙打卡活動 - Google Apps Script (GAS) 後端資料庫腳本
 * ==============================================================================
 * 
 * 【使用說明】
 * 
 * 1. 建立一個全新的「Google 試算表 (Google Sheet)」。
 * 2. 在試算表內建立兩個分頁（工作表），分別命名為：
 *    - 「Users」
 *    - 「Checkins」
 * 3. 分頁的欄位結構設計如下：
 *    - 「Users」分頁欄位（第 1 行標頭）：
 *      A1: User ID | B1: Display Name | C1: Total Points | D1: Last Checkin Date | E1: Checkin Count Today | F1: Auth Source | G1: Updated At
 *    - 「Checkins」分頁欄位（第 1 行標頭）：
 *      A1: Timestamp | B1: User ID | C1: Display Name | D1: Drive File URL | E1: File Name | F1: File Size (Bytes) | G1: Auth Source | H1: Points Awarded
 * 
 * 4. 建立一個「Google 雲端硬碟 (Google Drive)」資料夾，用來存放使用者上傳的打卡照片。
 * 5. 將該雲端硬碟資料夾的「共用權限」設定為「知道連結的任何人都可以檢視/讀取」（這樣 LINE 聯絡人或後台才可以透過連結看圖）。
 * 6. 在試算表上方選單點選「擴充功能」->「Apps Script」。
 * 7. 將 Apps Script 編輯器內原本的代码全部刪除，並貼上本檔案內的所有程式碼。
 * 8. 修改下方的「設定參數」：
 *    - `DRIVE_FOLDER_ID`：貼上您建立的雲端硬碟資料夾 ID。
 *    - `LINE_CHANNEL_ID`：填入您 LINE Login Channel ID（選填，用於更嚴格的 ID Token 驗證；如不提供，將跳過 Channel ID 比對，僅作基本效期與簽章驗證）。
 * 
 * 9. 點選 Apps Script 編輯器右上角的「部署」->「新增部署」。
 *    - 類型選擇：「網頁應用程式 (Web App)」。
 *    - 說明：填入版本說明（例如：v1）。
 *    - 執行身分：選擇「我 (Your Google Account)」。
 *    - 誰有權限存取：選擇「所有人 (Anyone)」（非常重要！否則 LINE LIFF 無法呼叫）。
 *    - 點擊「部署」，並授予權限。
 * 10. 複製部署成功後產生的「網頁應用程式 URL」（通常以 `https://script.google.com/macros/s/.../exec` 結尾）。
 * 11. 將複製的 URL 貼回前端專案 `app.js` 檔案中的 `GAS_API_URL` 變數中。
 */

// ==========================================
//  設定參數 (請根據您的 Google Drive 與 LINE 設定修改)
// ==========================================
const DRIVE_FOLDER_ID = '您的_GOOGLE_DRIVE_資料夾_ID_請填寫於此';
const LINE_CHANNEL_ID = ''; // 選填。例：'2006021989'

// 常量參數
const DAILY_POINT_CAP = 2; // 每日最多打卡錠數
const REWARD_TARGET_POINTS = 28; // 早鳥達標目標

/**
 * 網頁應用程式 POST 入口點
 */
function doPost(e) {
  try {
    const postData = JSON.parse(e.postData.contents);
    const action = postData.action;
    
    // 身分驗證與解析
    const auth = resolveUserIdentity(postData);
    if (!auth || !auth.userId) {
      return jsonResponse({ error: 'no_user_id', message: '無法解析使用者身分，請重新登入。' });
    }
    
    const userId = auth.userId;
    const displayName = auth.displayName;
    const authSource = auth.authSource;

    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const usersSheet = spreadsheet.getSheetByName('Users');
    const checkinsSheet = spreadsheet.getSheetByName('Checkins');
    
    if (!usersSheet || !checkinsSheet) {
      return jsonResponse({ error: 'sheet_missing', message: '後台資料庫結構設定錯誤，找不到 Users 或 Checkins 分頁。' });
    }

    const todayStr = getTaiwanDateString();

    if (action === 'getStatus') {
      const status = getUserStatus(usersSheet, userId, displayName, todayStr, authSource);
      return jsonResponse(status);
      
    } else if (action === 'checkInWithImage') {
      // 1. 檢查今日打卡上限
      const status = getUserStatus(usersSheet, userId, displayName, todayStr, authSource);
      if (status.todayCheckinCount >= DAILY_POINT_CAP) {
        return jsonResponse({
          success: false,
          message: `您今天已經完成了 ${DAILY_POINT_CAP} 錠的打卡上限囉！`,
          hint: '每天最多採計 2 錠，請明天再來喝水嫩 C 🍊',
          status: status
        });
      }

      // 2. 解析與儲存圖片到 Google Drive
      const imageBase64 = postData.imageBase64;
      const imageName = postData.imageName || 'liff_checkin.jpg';
      const imageSize = postData.imageSize || 0;
      
      if (!imageBase64) {
        return jsonResponse({ success: false, message: '請上傳打卡照片。', status: status });
      }

      let fileUrl = 'MOCK_OR_UPLOAD_ERROR';
      try {
        fileUrl = saveBase64ImageToDrive(imageBase64, imageName, userId);
      } catch (driveErr) {
        Logger.log('Drive Upload Error: ' + driveErr.toString());
        return jsonResponse({ success: false, message: '照片儲存失敗：' + driveErr.message });
      }

      // 3. 紀錄打卡明細到 Checkins Sheet
      checkinsSheet.appendRow([
        new Date(),
        userId,
        displayName,
        fileUrl,
        imageName,
        imageSize,
        authSource,
        1 // 本次打卡增加 1 點
      ]);

      // 4. 更新 Users Sheet 點數與今日打卡次數
      const newStatus = updateUserPointsAndCount(usersSheet, userId, displayName, todayStr, authSource);
      
      return jsonResponse({
        success: true,
        message: '打卡成功！已成功累積 1 錠 🍊',
        hint: newStatus.totalPoints >= REWARD_TARGET_POINTS ? '恭喜您！已達成早鳥 28 錠進度 🎁' : '繼續加油，天天補水 C！✨',
        status: newStatus
      });

    } else {
      return jsonResponse({ error: 'invalid_action', message: '不支援的請求操作類型。' });
    }
    
  } catch (err) {
    Logger.log('Global doPost Error: ' + err.toString());
    return jsonResponse({ error: 'system_error', message: '系統錯誤：' + err.toString() });
  }
}

/**
 * 統一 JSON 格式回傳
 */
function jsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * 解析並驗證使用者身分 (三層機制相容 OpenChat / 外部瀏覽器)
 */
function resolveUserIdentity(postData) {
  const idToken = postData.idToken;
  const userId = postData.userId;
  const displayName = postData.displayName || 'LINE 朋友';
  const authSource = postData.authSource || 'unknown';

  // 第一層：有 idToken，向 LINE API 伺服器驗證
  if (idToken) {
    try {
      const payload = verifyIdToken(idToken);
      if (payload && payload.sub) {
        return {
          userId: payload.sub,
          displayName: payload.name || displayName,
          authSource: 'idToken_verified'
        };
      }
    } catch (e) {
      Logger.log('LINE ID Token Verification Failed: ' + e.toString());
      // 若驗證過期/失敗且有傳 userId，基於 OpenChat/沙箱相容性，進行降級 fallback 處理
      if (userId) {
        return { userId: userId, displayName: displayName, authSource: 'fallback_expired_idtoken' };
      }
    }
  }

  // 第二、三層：在 LINE 社群沙箱或驗證受限時，信任前端經 SDK 解析的 userId
  if (userId) {
    return {
      userId: userId,
      displayName: displayName,
      authSource: authSource
    };
  }

  return null;
}

/**
 * 呼叫 LINE API 驗證 ID Token
 */
function verifyIdToken(idToken) {
  const url = 'https://api.line.me/oauth2/v2.1/verify';
  const options = {
    method: 'post',
    payload: {
      id_token: idToken,
      client_id: LINE_CHANNEL_ID // 可留空，若提供則會由 LINE 伺服器驗證是否與 Channel ID 一致
    },
    muteHttpExceptions: true
  };
  
  const response = UrlFetchApp.fetch(url, options);
  const code = response.getResponseCode();
  const content = response.getContentText();
  
  if (code !== 200) {
    throw new Error('LINE_VERIFY_HTTP_' + code + ': ' + content);
  }
  
  const resObj = JSON.parse(content);
  if (resObj.error) {
    throw new Error(resObj.error_description || resObj.error);
  }
  
  return resObj;
}

/**
 * 取得台灣時間 YYYY-MM-DD 字串
 */
function getTaiwanDateString() {
  return Utilities.formatDate(new Date(), 'GMT+8', 'yyyy-MM-dd');
}

/**
 * 從 Users 工作表查詢或註冊使用者的累積狀態
 */
function getUserStatus(sheet, userId, displayName, todayStr, authSource) {
  const data = sheet.getDataRange().getValues();
  let userRowIndex = -1;
  
  // 從第 2 行 (index 1) 開始查找
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === userId) {
      userRowIndex = i;
      break;
    }
  }

  if (userRowIndex === -1) {
    // 找不到使用者 -> 自動註冊新用戶
    sheet.appendRow([
      userId,
      displayName,
      0,          // 累積點數 (Total Points)
      todayStr,   // 上次打卡日期 (Last Checkin Date)
      0,          // 今日打卡次數 (Checkin Count Today)
      authSource, // 身分來源 (Auth Source)
      new Date()  // 註冊更新時間
    ]);
    
    return {
      totalPoints: 0,
      todayCheckinCount: 0,
      today: todayStr,
      hasToday: false
    };
  }

  const row = data[userRowIndex];
  let lastCheckinDate = row[3];
  let todayCount = Number(row[4]) || 0;
  
  // 日期格式相容處理 (若為 Date 物件轉為 YYYY-MM-DD 格式)
  if (lastCheckinDate instanceof Date) {
    lastCheckinDate = Utilities.formatDate(lastCheckinDate, 'GMT+8', 'yyyy-MM-dd');
  } else {
    lastCheckinDate = String(lastCheckinDate).split(' ')[0];
  }

  // 跨日重置今日打卡次數
  if (lastCheckinDate !== todayStr) {
    todayCount = 0;
    // 更新 Sheet 內的今日日期與計數為 0
    sheet.getRange(userRowIndex + 1, 4).setValue(todayStr); // 欄位 D
    sheet.getRange(userRowIndex + 1, 5).setValue(0);        // 欄位 E
    sheet.getRange(userRowIndex + 1, 7).setValue(new Date());// 欄位 G (Updated At)
  }

  return {
    totalPoints: Number(row[2]) || 0,
    todayCheckinCount: todayCount,
    today: todayStr,
    hasToday: todayCount > 0
  };
}

/**
 * 累加使用者的點數，並更新今日計數與日期
 */
function updateUserPointsAndCount(sheet, userId, displayName, todayStr, authSource) {
  const data = sheet.getDataRange().getValues();
  let userRowIndex = -1;
  
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === userId) {
      userRowIndex = i;
      break;
    }
  }

  if (userRowIndex === -1) {
    // 防呆防漏註冊
    sheet.appendRow([userId, displayName, 1, todayStr, 1, authSource, new Date()]);
    return { totalPoints: 1, todayCheckinCount: 1, today: todayStr };
  }

  const row = data[userRowIndex];
  const currentTotal = Number(row[2]) || 0;
  let lastCheckinDate = row[3];
  let todayCount = Number(row[4]) || 0;
  
  if (lastCheckinDate instanceof Date) {
    lastCheckinDate = Utilities.formatDate(lastCheckinDate, 'GMT+8', 'yyyy-MM-dd');
  } else {
    lastCheckinDate = String(lastCheckinDate).split(' ')[0];
  }

  let newTodayCount = 1;
  if (lastCheckinDate === todayStr) {
    newTodayCount = todayCount + 1;
  }

  const newTotal = currentTotal + 1;
  const rowNumber = userRowIndex + 1;

  // 更新 Users 欄位
  sheet.getRange(rowNumber, 2).setValue(displayName);     // 更新 Display Name (防更換)
  sheet.getRange(rowNumber, 3).setValue(newTotal);        // 更新 Total Points
  sheet.getRange(rowNumber, 4).setValue(todayStr);        // 更新 Last Checkin Date
  sheet.getRange(rowNumber, 5).setValue(newTodayCount);   // 更新 Checkin Count Today
  sheet.getRange(rowNumber, 6).setValue(authSource);      // 更新 Auth Source
  sheet.getRange(rowNumber, 7).setValue(new Date());      // 更新 Updated At

  return {
    totalPoints: newTotal,
    todayCheckinCount: newTodayCount,
    today: todayStr
  };
}

/**
 * 解碼 Base64 照片並儲存至指定的 Google Drive 資料夾，回傳該檔案的公開連結
 */
function saveBase64ImageToDrive(base64Data, originalFileName, userId) {
  // 1. 去除 Base64 前綴，例如 "data:image/jpeg;base64,"
  const commaIndex = base64Data.indexOf(',');
  let rawBase64 = base64Data;
  if (commaIndex !== -1) {
    rawBase64 = base64Data.substring(commaIndex + 1);
  }

  // 2. 解碼成 Blob 資料流
  const decodedBytes = Utilities.base64Decode(rawBase64);
  
  // 3. 取得副檔名與 Content-Type
  let contentType = 'image/jpeg';
  let ext = 'jpg';
  if (base64Data.indexOf('image/png') !== -1) {
    contentType = 'image/png';
    ext = 'png';
  } else if (base64Data.indexOf('image/webp') !== -1) {
    contentType = 'image/webp';
    ext = 'webp';
  }

  // 4. 重構儲存的檔名，格式：[UserId]_[時間戳記].[副檔名]
  const timestamp = new Date().getTime();
  const savedFileName = userId + '_' + timestamp + '.' + ext;
  const blob = Utilities.newBlob(decodedBytes, contentType, savedFileName);

  // 5. 取得 Google Drive 目標資料夾
  let folder;
  if (DRIVE_FOLDER_ID && DRIVE_FOLDER_ID !== '您的_GOOGLE_DRIVE_資料夾_ID_請填寫於此') {
    folder = DriveApp.getFolderById(DRIVE_FOLDER_ID);
  } else {
    // 預設建立並使用 Root 的預設資料夾
    const folders = DriveApp.getFoldersByName('LiffCheckins');
    if (folders.hasNext()) {
      folder = folders.next();
    } else {
      folder = DriveApp.createFolder('LiffCheckins');
    }
  }

  // 6. 建立檔案並設定共用權限
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  // 7. 回傳檔案下載或檢視 URL
  return file.getUrl();
}
