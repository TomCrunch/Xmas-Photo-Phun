// Optional: log every judged photo to a Google Sheet.
// 1. Create a Google Sheet. Extensions → Apps Script. Paste this file in.
// 2. Deploy → New deployment → Web app. Execute as: Me. Who has access: Anyone.
// 3. Copy the web app URL and run:  npx wrangler secret put SHEET_WEBHOOK_URL
function doPost(e) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["Time", "Photo #", "Player", "Challenge", "Score", "Status", "Caption"]);
  }
  const d = JSON.parse(e.postData.contents);
  sheet.appendRow([d.time, d.id, d.name, d.challenge, d.score, d.status, d.caption]);
  return ContentService.createTextOutput("ok");
}
