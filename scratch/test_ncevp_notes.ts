import "dotenv/config";

async function main() {
  const detailUrl = "https://evp.nc.gov/solicitations/details/?id=230955a1-9af5-f111-84eb-001dd803db57";
  const ua = "RFPTracker/1.0 (procurement-monitor)";
  const cookieJar: string[] = [];

  const mergeCookies = (res: Response) => {
    const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const rawCookies = getSetCookie ? getSetCookie.call(res.headers) : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")!] : []);
    for (const part of rawCookies) {
      const kv = part.split(";")[0]?.trim();
      if (kv) {
        const name = kv.split("=")[0];
        const idx = cookieJar.findIndex((c) => c.startsWith(`${name}=`));
        if (idx >= 0) cookieJar[idx] = kv;
        else cookieJar.push(kv);
      }
    }
  };

  // 1. Fetch detail page
  const res1 = await fetch(detailUrl, { headers: { "User-Agent": ua } });
  mergeCookies(res1);
  const html = await res1.text();
  console.log("Detail page status:", res1.status, "cookies:", cookieJar.map((c) => c.split("=")[0]));

  // Extract #notescontrol .entity-notes data attributes
  const notesDiv = html.match(/<div[^>]*class="[^"]*entity-notes[^"]*"[^>]*>/i)?.[0] || "";
  console.log("entity-notes div:", notesDiv.replace(/&#32;/g, " ").replace(/&quot;/g, '"'));

  await new Promise((r) => setTimeout(r, 2000));

  // 2. Fetch anti-forgery token
  const tokenRes = await fetch("https://evp.nc.gov/_layout/tokenhtml", {
    headers: { "User-Agent": ua, Cookie: cookieJar.join("; ") },
  });
  mergeCookies(tokenRes);
  const tokenHtml = await tokenRes.text();
  const token = tokenHtml.match(/value="([^"]+)"/)?.[1] || "";
  console.log("Token fetched:", Boolean(token));

  await new Promise((r) => setTimeout(r, 2000));

  // 3. Call /_services/entity-notes/863ea987-6d3e-ed11-9daf-001dd805ec0b
  const regardingMatch = notesDiv.match(/data-regarding="([^"]+)"/);
  const regarding = regardingMatch
    ? regardingMatch[1].replace(/&quot;/g, '"')
    : JSON.stringify({ Id: "230955a1-9af5-f111-84eb-001dd803db57", LogicalName: "evp_solicitation", Name: null, KeyAttributes: [], RowVersion: null });

  const notesUrl = "https://evp.nc.gov/_services/entity-notes/863ea987-6d3e-ed11-9daf-001dd805ec0b";
  // Try POST (Power Pages entity-notes uses POST with JSON body regarding + page + pageSize)
  const notesRes = await fetch(notesUrl, {
    method: "POST",
    headers: {
      "User-Agent": ua,
      "Content-Type": "application/json; charset=UTF-8",
      Accept: "application/json, text/javascript, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      __RequestVerificationToken: token,
      Cookie: cookieJar.join("; "),
      Referer: detailUrl,
    },
    body: JSON.stringify({
      regarding: JSON.parse(regarding),
      orders: [{ Attribute: "createdon", Direction: "Descending" }],
      page: 1,
      pageSize: 20,
    }),
  });
  console.log("entity-notes POST status:", notesRes.status);
  const notesText = await notesRes.text();
  console.log("entity-notes response:", notesText.slice(0, 1500));

  // 4. Also test if AttachmentUrlWithTimeStamp is downloadable without login (HEAD)
  try {
    const parsed = JSON.parse(notesText);
    const first = parsed?.Records?.[0];
    if (first?.AttachmentUrlWithTimeStamp) {
      const attUrl = new URL(first.AttachmentUrlWithTimeStamp, "https://evp.nc.gov").toString();
      await new Promise((r) => setTimeout(r, 2000));
      const headRes = await fetch(attUrl, {
        method: "HEAD",
        headers: { "User-Agent": ua, Cookie: cookieJar.join("; ") },
      });
      console.log("Attachment HEAD status:", headRes.status, "content-type:", headRes.headers.get("content-type"), "content-length:", headRes.headers.get("content-length"));
    }
  } catch {}
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
