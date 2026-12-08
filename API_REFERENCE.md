# myIO API-referencia

**Cél:** ez a dokumentum önmagában elegendő ahhoz, hogy egy fejlesztő vagy AI-asszisztens
klienst (mobil-/webalkalmazást, scriptet, okosotthon-integrációt) készítsen egy myIO
vezérlőhöz. API-szint: `info.json` → `"api": 3`.

> **Verzió-jelölés.** Két aktuális firmware van: **3.12.2** (Arduino Due) és **4.3.2**
> (Arduino GIGA). Az alap a 3.12.2: minden **jelöletlen** funkció mindkét firmware-ben él.
> A **[4.x]** jelű funkciók csak a 4.x (GIGA) firmware-ben érhetők el; ha egy funkció egy
> konkrét verzióban jelent meg, azt írjuk ki (pl. **[4.2+]**). Ha a jövőben egy funkció
> kikerül, azt **[−<verzió>]** jelöli (attól a verziótól már nem elérhető). A kliens a
> `version` mezőből (`info.json`) döntsön képességekről.

---

## 1. Áttekintés, transzportok

| Csatorna | Port | Mire való |
|---|---|---|
| **HTTPS** **[4.42.9+, V4]** | 443 | Web UI, JSON-lekérdezések, `command:` vezérlés, fájl fel-/letöltés — TLS, kulcs-pinnel (2.3) |
| **HTTP** | 80 | Web UI, JSON-lekérdezések, `command:` vezérlés, fájl fel-/letöltés, Shelly-webhook. **[4.42.9+, V4]:** csak `301` → HTTPS + Shelly-webhook |
| **App-socket** (nyers TCP, soronkénti protokoll) **[−4.42.9 V4-en]** | 843 | Mobilalkalmazás: tömör állapot-sorok + ugyanazok a JSON-ok HTTP-fejléc nélkül. V4-en a 4.42.9-től megszűnt (a DUE-n marad) |
| **Soros port** (USB / kijelző-UART) | 115200 | `?parancs.` / `!parancs.` keretezés; admin-szintű |
| **UDP broadcast** (kimenő) | 17000 | Relé-állapot hirdetés a helyi hálózatra |

Fontos alapok:

- **TLS:** a V4 (GIGA/Opta) a 4.42.9-től csak HTTPS-en (443) szolgál ki, lásd 2.3. A 3.12 (DUE) és a régebbi 4.x
  firmware-ben nincs TLS — ott csak helyi hálózatra tervezve.
- HTTP/1.1. A válasz után a vezérlő alapesetben bontja a kapcsolatot (a törzs végét a zárás jelzi). **4.42.13-tól** a
  GIGA LAN-portján (HTTPS) a kapcsolat nyitva maradhat a következő kérésre — a szabályok: 2.3, 7. pont. Más firmware-en /
  más úton ne számíts keep-alive-ra; aki biztosan a régi viselkedést akarja, küldjön `Connection: close`-t.
- A vezérlőnek kevés párhuzamos socketje van (3 HTTP listen-socket). Kliensből **egyszerre
  legfeljebb 1-2 kérést** futtass, a pollozást ne vidd 1 s alá.
- A mérési értékek **fixpontos egészek**: a hőmérők JSON-beli `temp` mezője **×100** (21,5 °C → `2150`),
  a termosztát-küszöbök, a pára és az univerzális szenzor **×10** (21,5 °C → `215`); a többinél (SDM, PCA-szint) ott jelezzük.
- A JSON-válaszok **jogosultság-szűrtek**: amihez a bejelentkezett felhasználónak nincs joga,
  az a kulcs **meg sem jelenik**. Kliens sose számítson fix kulcskészletre.

## 2. Hitelesítés

### 2.1 HTTP Basic (port 80)

Minden HTTP-végpont Basic auth-ot kér (kivétel: `/shellyhook`, ld. 8. fejezet):

```
Authorization: Basic base64(felhasznalo:jelszo)
```

Hibás/nincs azonosító → `401` + `WWW-Authenticate: Basic realm="Secure Area"`.

**Bejelentkezés-fék [3.12.28 / 4.16.1+]** (a 80-as porton és az app-socketen közösen, **IP-címenként**):
egy IP-ről 5 *különböző* rossz jelszó büntetlen, a 6. különböző után az IP 15 s-ra zárolódik, minden
további különböző rossz jelszó a zárat duplázza (30 s, 1 perc … max. 15 perc). Zár alatt a szerver
a jelszót **nem ellenőrzi** (a helyeset sem), a válasz `429 Too Many Requests` + `Retry-After: <s>`
(nincs `WWW-Authenticate`, a böngésző nem dob jelszóablakot). **Ugyanaz** a rossz jelszó ismételve
(böngészőben mentett régi jelszó, jelszócsere után pollozó kliens) nem számít és nem zárol — a
kliens tehát a saját rossz jelszavával sosem zárja ki magát, de a 401-et kezelnie kell. Más IP-ről
érkező kliensekre a zár nincs hatással. A sikeres belépés nem nulláz; a számláló zár nélkül 30
perc, zár után 24 óra csend után felejt. Kliens-ajánlás: 429-nél a `Retry-After` letelte előtt ne
próbálkozz újra, és ne küldj váltakozó jelszavakat. Port-továbbítás + NAT-hairpin (masquerade)
mögött minden WAN-kliens a router IP-jeként látszik — ott a zár az összes távoli klienst együtt érinti.

**CORS (böngészős kliensek más originről — pl. a myIO app PWA-kiadása):**
a szerver minden JSON-válaszra, a statikus `.json`/`.jsn` fájlokra, a 401-re és
a fájlkezelő PUT/letöltés-válaszaira `Access-Control-Allow-Origin: *` fejlécet ad,
az `OPTIONS` kérésre (preflight) pedig hitelesítés nélkül `204`-et válaszol
`Allow-Methods: GET, POST, PUT, OPTIONS` + `Allow-Headers: Authorization,
Content-Type` fejlécekkel. A hozzáférést továbbra is a Basic auth védi — a CORS
csak az origin-korlátot oldja, jelszó nélkül ugyanúgy 401 jár.

Jogosultsági szintek: `0` = admin, `1` = szerkesztő (editor), `2` = felhasználó (user).
A user-szint csak állapotot olvashat és a számára engedélyezett elemeket kapcsolhatja;
a konfigurációs parancsok editor/admin szintet kérnek.

Elemenkénti jog: Read/Write bitek (kapcsolóknál Hit/Press). Jog nélküli elem a JSON-ból kimarad,
a rá adott parancs csendben elutasítódik.

### 2.2 App-socket (port 843) **[−4.42.9 V4-en: megszűnt; DUE: marad]**

1. TCP-kapcsolat nyitása után **első sorként** a `base64(felhasznalo:jelszo)` stringet kell küldeni.
   (Egyetlen `.` első sorként = ping, a szerver bont.)
2. Ezután soronként parancsok küldhetők (ld. 9. fejezet).
3. A kapcsolat végét a szerver `.` (normál) vagy `!` (riasztás aktív) sorral jelzi.
4. **[3.12.28 / 4.16.1+]** A bejelentkezés-fék (ld. 2.1) itt is él, közös IP-nkénti számlálóval: zár alatt az
   első sort a szerver nem ellenőrzi, a kapcsolat parancsválasz nélkül `.`-tal zárul (mint rossz jelszónál).

### 2.3 HTTPS és kulcs-pin **[4.42.9+, GIGA/Opta]**

A 4.42.9-es V4-firmware-től a teljes web-UI és API **csak a 443-as porton, TLS-en** érhető el. A 3.12 (DUE) és a
régebbi 4.x firmware változatlanul sima HTTP-t beszél a 80-on — a kliens az `info.json` `https` mezőjéből
(vagy a 80-as 301-ből) ismeri fel, melyikkel beszél.

- **Protokoll:** csak TLS 1.2; ECDHE-ECDSA + AEAD: `0xC02B` AES-128-GCM (szerver-preferencia), `0xCCA9`
  ChaCha20-Poly1305, `0xC02C` AES-256-GCM; görbe x25519 / P-256; újratárgyalás tiltva; session-ID-folytatás
  (rövid kézfogás). TLS 1.0/1.1/1.3, RSA-kulcscsere, CBC: elutasítva. Kézfogás-korlát: teljes kézfogás 4/s (puffer 8),
  fogadás 20/s; W5500-LAN-on 3 párhuzamos 443-as kapcsolat várakozhat.
- **Tanúsítvány:** a vezérlő saját P-256 kulcsával **önaláírt** (nem PKI-s). SAN = `<DHCP-név>.local`
  [+ `<host>.local`] + `myio.local` + annak az interfésznek az IP-je, amelyen a kérés jött (LAN / WiFi-STA / AP
  külön tanúsítvány). Érvényesség: determinisztikus 365 napos időszakok 2026-01-01-től, egyenként 397 napig
  érvényesek (32 nap átfedés); óra nélkül a build-dátum időszaka. A tanúsítvány cserélődhet, **a kulcs nem**.
- **Kulcs-pin = `SHA-256(SubjectPublicKeyInfo)`**, 64 hex-jegy (curl-alakban `sha256//<base64>`). A natív
  kliensek ezt ellenőrzik (a hosztnév/CA-lánc helyett). Források, a megbízhatóság sorrendjében:
  USB-soros `?tls.` · GIGA-kijelző Diag „TLS kulcs” (első 32 jegy) · felhő: retained `myioc/<devId>/tls` =
  `{"v":1,"port":443,"spki":"<hex>","exp":<Unix>}` (a hitelesített eszköz-csatornán) · `info.json` `tls_spki`
  (ez ugyanazon a — még nem igazolt — kapcsolaton jön, csak az első kapcsolat utáni összevetésre jó).
- **Kliens-recept** (így működik a myIO app, a Homey-app 2.3.0, a matterbridge-myio 0.2.0 és a myio-mcp 1.8.0):
  1. *Séma-felismerés jelszó nélkül:* ismeretlen vezérlőnél az első kérés **hitelesítés nélkül** menjen a 80-as portra
     (pl. `GET /info.json`). `301` + `Location: https://…` = HTTPS-es firmware; bármi más válasz (`401`) = régi
     firmware / V3, marad a http. Így a jelszó nem megy ki nyíltan egy HTTPS-es vezérlő felé.
  2. *Kulcs-ellenőrzés a kérés ELŐTT:* a TLS-kézfogás után, mielőtt bármit küldene, a kliens számolja ki a kapott
     tanúsítvány pinjét, és vesse össze az ismerttel. A CA-lánc és a hosztnév ellenőrzése itt értelmetlen (önaláírt);
     a hitelességet a pin adja. (Node: saját `tls.connect` + `http.request({createConnection})` — a
     `checkServerIdentity` önaláírt tanúsítványnál nem fut le; Dart: `HttpClient.connectionFactory` +
     `SecureSocket.peerCertificate`; Python: `ssl` + `getpeercert(binary_form=True)`.)
  3. *Pin-forrás:* igazolt (felhő `/tls`, USB, kijelző – kézzel megadva) > az első kapcsolat kulcsa (TOFU: a
     felhasználónak „nem igazolt”-ként, az ujjlenyomattal együtt megmutatva).
  4. *Ragadós:* egyszer HTTPS → mindig HTTPS, nincs visszaesés http-re. Pin-eltérésnél a kliens **ne küldjön semmit**,
     és jelezzen; feloldás csak a felhasználó kifejezett lépésére (új ujjlenyomat vagy a régi „elfelejtése”).
  5. *Firmware-frissítés menet közben:* http-üzemben kapott https-`301`-re a kliens álljon át, és a kérést HTTPS-en
     ismételje meg (a 80-as port a kérést nem hajtotta végre).
  6. *Port-továbbítás:* a 80-as port `Location`-je távolról nem használható (helyi cím) → a routeren a cél a 443 legyen;
     a kliens a beállított (nem 80-as) porton próbáljon TLS-t, ha a sima HTTP-re nem jön értelmes válasz.
  7. *Kapcsolat-újrahasználat és munkamenet-folytatás:*
     - **4.42.13-tól, a GIGA LAN-portján:** hitelesített HTTP/1.1 `GET` után – ha a kérésben nincs `Connection: close` –
       a vezérlő nyitva hagyja a kapcsolatot (`Connection: keep-alive`; a törzs `Transfer-Encoding: chunked`, vagy
       `Content-Length` szerinti). A következő kérés kézfogás nélkül megy (pl. `info.json` ~10 ms a ~95 ms helyett).
       A vezérlő **egyszerre egy** TLS-munkamenetet tart: a nyitva hagyott kapcsolatot **4,5 s tétlenség után** vagy
       **új bejövő kapcsolat érkezésekor** bontja. Ha a kérésed épp egy ilyen bontással keresztezi egymást (a
       kapcsolat válasz nélkül zárul), ismételd meg új kapcsolaton – a szokásos HTTP-kliensek a már lezárt kapcsolatot
       maguktól eldobják. A válasz után zár, mint eddig: `Connection: close` kérésre, nem-`GET` kérésnél, 204 / 304-nél,
       hibaválasznál (4xx / 5xx), valamint az Optán és a WiFi-interfészen.
     - **Ahol nincs kapcsolat-újrahasználat** (Opta, WiFi, 4.42.9–4.42.12, vagy `Connection: close`-zal): a sűrűn lekérdező
       kliens tegye el és adja vissza a TLS-munkamenetet (session-ID): a rövid kézfogás a GIGA-n ~12 ms a teljes
       ~54 ms helyett (LAN, kliens-oldalon mérve), és a vezérlőt is kíméli.
  ```bash
  curl -k --pinnedpubkey 'sha256//<a pin base64-ben, ?tls.>' -u admin:JELSZÓ https://192.168.1.170/info.json
  ```
  (A `-k` csak a CA-lánc hiányát engedi el; a `--pinnedpubkey` a kulcsot igenis ellenőrzi — rossz pin: curl exit 90.)
- **80-as port (4.42.9+):** minden kérésre `301 Moved Permanently`, `Location: https://<host>/<út>`
  (`Cache-Control: no-store`). A `<host>` a `Host` fejléc, ha helyi cél (IP / `.local` / pont nélküli név,
  `:port` levágva), különben az interfész IP-je. A 80-as kérést a vezérlő **nem hitelesíti**: a bejövő
  `Authorization` fejlécet nem nézi, nem számol bejelentkezés-féket, nem naplózza — régi kliens, amely
  sima HTTP-n jelszót küld, azt nyíltan küldi el (frissítsd a klienst). **Kivétel:** `GET /shellyhook?…`
  változatlanul a 80-on fut (8. fejezet). WiFi-n a 80-at egy socket nélküli (nyers lwIP) figyelő szolgálja ki.
- **TLS-indítási hiba** (nincs memória / hardveres véletlenszám / kulcs): **éles** firmware-ben a vezérlő
  webes felülete és API-ja **elérhetetlen** (sima HTTP nincs); fejlesztői buildben sima HTTP a 80-on. Az ok:
  soros napló, eseménynapló `System,TLS-FAIL,<röviden>,<ok>`, `?tls.`, GIGA-kijelző Diag „TLS kulcs: HIBA: …”.
- **Soros (USB):** `?tls.` — pin (hex + curl-alak), időszak, interfészenkénti tanúsítványok, kézfogás-statisztika,
  a 80-as átirányító számlálói (kulcsot soha nem ír ki). Fejlesztői build: `?http1.` / `?http0.` a LAN 80-as
  portján a következő újraindításig visszaadja / elveszi a sima HTTP-t (csak USB-n; éles firmware-ben nincs).

## 3. Elem-azonosítók (ID-térkép)

Az ID-k minden csatornán (parancs, JSON, időzítő, gomb-esemény) azonosak:

| ID | Elem |
|---|---|
| 1–64 | Relé (1-alapú) |
| 101–116 | FET/PWM csatorna (régi hardver, `#ifdef FETPWM`) |
| 201–216 | FET-fade változat |
| 501–520 | Csoport (a csoport-parancsok az 500 alatti értéket automatikusan +500-zal értik) |
| 1000–1899 | Slot-betöltés esemény (jelenet; 1000+slot = minden, 1100+ kategóriánként) |
| 2001–3024 | PCA (dimmer) csatorna ki/be vagy érték (2001 = 1. csatorna) |
| 4001–5024 | PCA-fade változat (fokozatos fel/le futtatás) |

A tényleges darabszámok eszközfüggők, az `info.json`-ból olvashatók ki:
`RQ` (relé), `SQ` (kapcsoló), `PCAQ` (PCA-csatorna), `SHQ` (Shelly), `SENQ` (univerzális szenzor).
**PCAQ akár 160 is lehet** — a 2001+PCAQ feletti ID-ket ne címezd.

Szenzor-azonosítók (a `sensor.json`-ban és aktivátorként):

| ID | Szenzor |
|---|---|
| 1–100 | 1-Wire hőmérő (EEPROM-azonosító) |
| 101–110 | Páraszenzor |
| 200 | Impulzusos fogyasztásmérő |
| 201–203 / 204–206 / 207–209 | SDM teljesítmény / feszültség / áram fázisonként |
| 255 | Nap (napkelte/napnyugta aktivátor) |
| 300 + n | Univerzális szenzor *n* aktivátor-hivatkozása (maga a szenzor: 0–100, a 0-s a soros harmatpont). **[4.x]** relé + PCA-keverő; **[4.4]** FET-keverő + ki/be módú PCA is. A web-UI szenzor-listái 4.3-tól kínálják fel (uSensor optgroup). |

## 4. Vezérlő parancsok — `GET /command:<parancs>`

Az állapot-változtató parancsok URL-be írva mennek:

```
GET /command:r_ON=5            → 5. relé BE
GET /command:PCA*2001=128      → 1. PCA-csatorna 128-ra (0–255)
GET /command:g_INV=1           → 1. csoport váltása
```

Nyelvtan:

- `nev=ertek` — egyszerű beállítás/kapcsolás.
- `nev*index=ertek[,ertek2,...]` — indexelt („csillagos”) parancs, több paraméterrel.
- Több parancs `&`-tel fűzhető össze.
- A válasz egy rövid HTML nyugtázó oldal (nem JSON). Az eredményt a következő
  állapot-lekérdezésből olvasd vissza.
- Ugyanezek a parancsok POST-tal is mehetnek (`POST /info.json`, body: `nev=ertek`,
  `Content-Type: application/x-www-form-urlencoded`) — a web UI így küldi őket.
- **A POST-törzs hosszkorlátja vezérlőnként más** (a nyers, URL-kódolt bájtok száma):
  **4.x: legfeljebb 1023 bájt** — az ennél hosszabb törzsből egyetlen parancs sem fut le;
  **[4.30.4+]** az API-végpontokon (`*.json`, pl. `POST /info.json`) a válasz `413 Payload Too
  Large`, oldal-űrlapnál 200 + hibaüzenet a visszakapott oldalon (4.30.4 előtt mindig 200, a
  hiba kívülről nem látszott). **Due 3.x: legfeljebb 255 bájt** — **[3.12.46+]** a hosszabbra
  `413 Payload Too Large` a válasz, és egyetlen parancs sem fut le; **3.12.45-ig a 255 bájt
  feletti rész CSENDBEN levágódott**, a csonka eleje (a félbevágott utolsó parancs is, pl.
  `pWritePermission=6` a `…=67`-ből) lefutott, a válasz 200 volt. Napló mindkét generáción:
  `System,HTTP-413,<ip>,len=<bájt>,user=<slot>,cnt=<n>` (azonos IP-ről az 1. és minden 50.). Hosszú listát ezért a
  `&`-határokon darabolj (Due-n ~250, 4.x-en ~1000 bájtos kérésekre); a kiválasztó
  parancsok (`permissionsUser=<slot>` stb.) hatása a kérések között megmarad, de ha más
  kliens is dolgozik, minden darab elejére tedd ki újra.
- **[3.12.30+ / 4.17.1+]** Érvénytelen (negatív, túl nagy vagy rossz tartományú) indexű/azonosítójú
  parancs **no-op**: nem ír, nem kapcsol (pl. `fet*4018=…`, `PCA*4018=…`, `r_ON=300`, `PCAMIN*0=…`),
  hibát sem ad, és a `&`-tel fűzött többi parancs ugyanúgy lefut. A fade-azonosítót (201+, 4001+)
  a közvetlen elemparancsok nem fogadják: a bázis-ID-t küldd (pl. `PCA*2018=…`, `PCA_ON=2018`).

### 4.1 Elemvezérlés (user-szinttől, elem-jog ellenőrzéssel)

| Parancs | Hatás |
|---|---|
| `r_ON=<id>` / `r_OFF=<id>` / `r_INV=<id>` | Relé be / ki / váltás (id: 1–64) |
| `PCA_ON=<id>` / `PCA_OFF=<id>` / `PCA_INV=<id>` | PCA-csatorna be (MAX-szint) / ki (MIN-szint) / váltás (id: 2001+ vagy 1-alapú) |
| `PCA*<id>=<0..255>` | PCA-csatorna konkrét értékre. Ha a csatornán be van állítva időzítő (`PCA_timer`), a MIN fölé állítás **elindítja/újraindítja** azt (a beállított érték megmarad, lejáratkor MIN-re kapcsol); MIN-re állítás leállítja az időzítőt és a késleltetést |
| `f_ON=<id>` / `f_OFF=<id>` / `f_INV=<id>`, `fet*<id>=<v>` | FET/PWM (csak régi hardveren) |
| `pulse*<id>=<ms>` | **[3.12.37+ / 4.23.0+]** Impulzus: a kimenet BE most, és a firmware `<ms>` (1–60000) múlva KI kapcsolja — az időzítés az eszközön fut, a hossza nem függ a hálózati késéstől (pl. zsaluzia-lamella billentése, kapunyitó). id: relé 1–64, FET 101+, PCA 2001+ (fade-ID és csoport nem). A BE/KI a rendes úton megy (védelem-pár, időzítő, napló). Ugyanarra a kimenetre újraindul az új hosszal; az adott kimenetre küldött közvetlen parancs (`r_*`, `PCA_*`, `PCA*`, `f_*`, `fet*`) törli a függő impulzust. Jog: mint az `r_ON`/`PCA_ON`. Régebbi firmware csendben figyelmen kívül hagyja (a kimenet nem kapcsol). Példa billentésre: `r_OFF=13&pulse*12=300` |
| `g_ON=<id>` / `g_OFF=<id>` / `g_INV=<id>` | Csoport be / ki / okos-váltás (id: 1–20 vagy 501+) |
| `s_hit=<id>` / `s_press=<id>` / `s_release=<id>` | Gomb-esemény szimulálása (rövid/hosszú/elengedés) |
| `usens*<id>=<érték×10>` | **[4.x]** Univerzális szenzor értékének beküldése (pl. `usens*3=215` = 21,5) |
| `thsens*<eepromID>=<érték>` / `humsens*<id>=<érték>` | Hő-/páraszenzor-érték injektálás |
| `dps*1=<érték>` | **[3.12.3+ / 4.x]** Soros harmatpont-szenzor értéke (4.x: 0-s usensor; DUE: a `dps_eid` szerinti hőszenzor-ID-be, ×10) |
| `LogOut=1` | Kijelentkezés |

### 4.2 Konfiguráció (editor/admin szint) — válogatás

Elnevezések: `r_descr*<id>=<szöveg>`, továbbá `p_descr` (PCA), `g_descr` (csoport),
`s_descr` (bemenet), `t_descr` (hőmérő), `h_descr` (pára), `u_descr` (usensor),
`sh_descr` (Shelly), `slo_descr` (slot).

Relé/PCA paraméterek: `r_timer*<id>=<s>`, `r_delay*<id>=<s>`, `PCA_timer`, `PCA_delay`,
`PCAMIN*<id>=<0..255>`, `PCAMAX`, `PCAFadeSpeed`, `min_temp_ON*<id>=<×10>`,
`max_temp_OFF*<id>=<×10>`, `thermoActivator*<id>=<szenzorID>`, `PCA_thermoActivator`,
`PCA_temp_MIN`, `PCA_temp_MAX`.

Kapcsolók (billenő logika — a parancs a flag-et *invertálja*, értéke az elem indexe):
`relaysInvert=<id>`, `relaysAlarm=<id>`, `relaysJustOn=<id>`, `PCAInvert`, `PCAAlarm`,
`PCAJustOn`, `PCA_PWM`, `PCAMixer`, `pullUpGroup=<gid>`, `switchEnabled=<id>`,
`switchNC=<id>`, `hitBlockEnabled=<id>`, `protectionPriority=<index>`.

Struktúrák: `relayProtection*<index>=<elemA>,<elemB>`, `relayJoiner*<index>=<elemA>,<elemB>`,
`relay_group*<gid>=<taghely>,<elemID>`.

Globálisok: `MYIOname=<név>`, `tz=<óra>`, `latitude=<fok>`, `longitude=<fok>`,
`hitTimeLimit=<ms>`, `pressTimeLimit=<ms>`, `protCooldown=<s>` **[4.x]**, `tempTimer`,
`humTimer`, `mixerTimer`, `impulsePerUnit`, `consumptionUnit=<szöveg>`, `T_Sync=1`
(NTP-szinkron most).

1-Wire újrakeresés futásidőben **[4.27]**: `ow_scan=1` (editor-jog) — a vezérlő újra végigkeresi a saját 1-Wire
buszait (GIGA), és RESCAN-kérést küld az online Ext16-panelek AUX-buszára (Opta; ugyanaz, mint az `ow_rescan*1=1`).
A keresés a főciklusban fut, szenzoronként kb. 0,1 s-ig blokkol; az új hőmérő a következő szabad azonosítót kapja
(`sensor.json`), a nevét a `t_descr*<ID>=<név>` állítja. Válasz-üzenet: `1Wire scan started`, busz nélküli
vezérlőn hiba (`1Wire scan: no bus on this controller`). 4.26-ig a saját buszokat csak a boot és az admin
`ReInit=1` kereste újra, az utóbbi is csak bekötött kijelzővel.

Automatikus nyári időszámítás (EU) **[3.12.35 / 4.18.9+]**: `dst_auto=<0|1>` — **érték-szemantika**
(nem billenő, ismételve is ugyanazt állítja), azonnal EEPROM-ba (47) íródik, mentés nem kell.
Alapból **1** (a gyári/szűz EEPROM is BE-t jelent). Bekapcsolva a `tz` a **téli (normál)** eltolás,
a vezérlő március utolsó vasárnap 01:00 UTC-től október utolsó vasárnap 01:00 UTC-ig +1 órát ad hozzá;
az átállás percen belül, magától történik (óra + napkelte/napnyugta + következő időzítő; naplósor
`System,DST,<0|1>,tz=<hatályos eltolás>`). A `/setup` lap változói: `dst_auto` (a pipa) és `dst_now`
(1 = most nyári idő; a hatályos eltolás `timeZone + dst_now`). Ugyanettől a verziótól a `tz=<óra>`
(−24..24) **azonnal** átállítja az órát az eltolás-különbséggel (eddig csak a következő NTP-szinkronnál),
a kézi `year`/`month`/`day`/`hour`/`minute` pedig helyes helyi időnek számít. Régebbi firmware-en a
`dst_auto` hatástalan, a `tz` a teljes (nyáron kézzel átírt) eltolás.

myIO DewPoint **[3.12.3+ DUE]** (a Setup oldalon; a 4.x-en ugyanez `dpo_pca*1`/`dpo_per*1`
a Sensors oldalon): `dps_en=<0|1>`, `dps_eid=<0..99>` (cél hőszenzor EEPROM-ID, 0 = nincs
tárolás), `dps_pca=<0|2001..>` (csak PWM-jelölt PCA), `dps_per=<1..300>` (mp).

Időzítők: `t_id=<slot>` kiválasztás után `t_month`, `t_day`, `t_hour`, `t_minute`,
`t_days=<hétnap-bitmaszk, Hé=64..Va=1>`, `t_sunrise=<0|1|2>`, `t_sunset=<0|1|2>`, `t_event=<típus>`,
végül `t_eventParam=<cél-ID>` (ez commitol). `new_timerSlot=1`, `del_timerSlot=<slot>`.
A nap-mezők **[4.3.8+]** három állapotúak: `0` = nincs, `1` = a napkelte/napnyugta **után**,
`2` = **előtte**; az eltolás nagyságát ilyenkor a `t_hour` (0–23) és `t_minute` (0–59) adja
(`80` = „–”, `90` = „all” → 0 perc). Az eltolás felső határa **240 perc (4:00)** – a vezérlő
ennél nagyobb értéket a tárolás előtt és a kiértékelésnél is levág. A `1` + `t_hour=80` a
korábbi „pontosan napkeltekor” viselkedés, ezért a régi `timer.csv` konverzió nélkül érvényes
marad. Az eredő időpont a nap határán körbefordul (mod 24 óra).

Smart Grid / SG-Ready **[3.12.9 / 4.4.2]** (a `/sg` oldal): `sg_en=1` (billenő),
`sg_k1=<id>`, `sg_k2=<id>` — az egységes ID-térben: relé `1..64` VAGY PCA-kimenet
`2001..2001+PCAQ-1`; `0` = leválasztás (K1 ≠ K2; Védelem/Csatoló-párban szereplő
kimenet kerülendő — a fw a K1==K2-t és az érvénytelen ID-t elutasítja),
`sg_lim=<1..120>` (EVU-zár időkorlát percben, alap 120), `sg_mode=<1..4>`
(azonnali kézi módváltás: 1 = tiltás/EVU-zár [K1=BE,K2=KI], 2 = normál [KI,KI],
3 = ajánlott bekapcsolás [KI,BE], 4 = kényszerített futás [BE,BE]). PCA-kimenetnél
BE = PCAMAX, KI = PCAMIN. Minden mező azonnal perzisztál (EEPROM 36–42: en,
K1 lo/hi, K2 lo/hi, limit, mód). Időzítő-integráció: `t_event=18` +
`t_eventParam=<1..4>` — az időzítő a megadott üzemmódra vált. A vezérlő a
kontakt-párt percenként visszaírja (reteszelés); a tiltás (1) a `sg_lim`
lejártakor magától normálra (2) vált (M60 navbar-üzenet). Újraindítás után az
1-es mód nem áll vissza (normálra vált), a 2/3/4 megmarad.

MIA – myIO Intelligens Asszisztens, öntanuló réteg **[4.11+]** (a `/ai` oldal): `ai_en=1` (billenő mester-kapcsoló),
`ai_feat=<maszk>` (1 = zóna-hőmodell, 2 = ablaknyitás-érzékelés; **[4.12+]** 4 = öntanuló
előfűtés, 32 = fűtés-szünet nyitott ablaknál — beavatkozók, alapból KI; a 8/16 bit fenntartott,
a fw maszkolja), `ai_wd=<10..500>` (ablak: esés °C×100, alap 50), `ai_wm=<2..15>` (perc, alap 5),
`ai_wh=<5..240>` (perc, alap 30), `ai_reset=<relé-ID|0>` (tanult értékek törlése, 0 = mind);
**[4.12+]** `ai_pm=<15..240>` (előfűtés: legfeljebb ennyi perccel a váltás előtt, alap 120),
`ai_pd=<1..6>` (zónánként napi max. indítás, alap 3), `ai_xa=<relé-ID>` (billenő: a zónában MIA
nem avatkozhat be). Minden mező azonnal perzisztál (`ai.jsn`). Beavatkozó bit / MIA / zóna KI →
a tartás azonnal old, a relé visszakerül a termosztáthoz (ld. 10/H).
**[4.13+]** `ai_xt=<relé-ID>` (billenő: a zóna kizárása a túllövés-mentes szabályozásból),
`ai_mo*<relé>=<0..120>` / `ai_mf*<relé>=<0..120>` (zónánként min. BE / KI idő percben, csak MIA
előre-kapcsolásaira; 0 = automatikus: 10, padló-jellegű zónán 30). A TPI-bit (8) az `ai_feat` maszkban.

Riasztóközpont / SIA DC-09 vevő **[4.5.8+]** (a `/alarm` oldal): `al_en=1` (billenő),
`al_port=<1024..49151>` (80/843 tiltott), `al_tcp=1` / `al_udp=1` (billenők; az UDP
azonnal, a TCP csak újraindítás után), `al_acct=<fiók>` (üres = bármely), `al_sup=<perc>`
(felügyelet, 0 = ki), `al_ats=1` (billenő: ACK időbélyeg), `al_s<p>=<usens-id>`
(partíció p=1..ALARM_PARTQ → univerzális szenzor, 0 = leválasztás; auto-enable +
failsafe KI), `al_sim=<DC-03 adat>` (pl. `Nri1/BA01` – szimulált esemény ugyanazon a
dekóderen), `al_reset=1` (számlálók + partíció-memória), `AlarmSave=1` (alarm.jsn +
usensor.jsn). Részletek: 10/F.

Program-motor **[4.10+]** (a `/prog` oldal): `prog_reload=<N|0>` (a `prog/N.txt` újratöltése +
újrafordítása a loop-kontextusban, egy program/kör; `0` = mind), `prog_run=<N>` (kézi egyszeri
futtatás a következő körben — tiltott programon is, ha a fordítása jó), `progen*<N>*<0|1>`
(RAM-szintű engedélyezés/tiltás; a fájl `#enabled` sora az igazság — azt az UI a `PUT /prog/N.txt`-vel
írja át, majd `prog_reload`). Részletek: 10/G.

Slotok: `sav_all=<slot>` (vagy `sav_r/sav_p/sav_gr/sav_pr/sav_sw/sav_gl/sav_f/sav_eman`,
továbbá `sav_net`/`lo_net` **[4.x]**), `lo_all=<slot>` (ill. `lo_*`), `new_slot=1`,
`del_slot=<n>`, `bootUpSlot=<n>`, név: `slo_descr*<n>=<név>` (≤ 20 karakter). A `sav_all` és a `lo_all` az aktív
slotot is átállítja, a részenkénti `sav_*` nem. A betöltés csak azt írja felül, ami a slotban van. Lekérdezés:
**[4.30.6/3.12.48]** `slots.json` (aktív, indító, nevek).

Indító slot és a `BUS` kulcs: a `bootUpSlot=<n>` azonnal az EEPROM-ba írja az indító slotot (mentés nem kell), a
slot fájljait nem módosítja. Az általános beállítások mentése (`sav_gl`, `sav_all`) az éppen érvényes indító slot
számát a `slot_<n>/globals.xml` `BUS` attribútumába is kiírja, a betöltésük (`lo_gl`, `lo_all`, és az induláskori
betöltés is) pedig ezt az értéket visszaírja indító slotnak. Az indító slot így a betöltött slottal együtt vált: ha
pl. a „Hűtés” slot `BUS`-a a saját száma, a betöltése után újraindításkor is a Hűtés indul, egy `BUS=0`-s slot
betöltése pedig a 0-st teszi indítóvá. Ha egy slotot tartósan indítónak szánsz: töltsd be (`lo_all=<n>`), majd
`bootUpSlot=<n>`, végül `sav_gl=<n>` — különben a slotban tárolt régi `BUS` a következő betöltéskor (az induláskorit
is beleértve) felülírja a beállítást.

Felhasználók: `new_userSlot=1`, `del_userSlot=<n>`, `userName*<slot>=<név>`,
`pwd*<slot>=<base64(user:pass)>` (**[4.42.2+]** a jelszó – a `:` utáni rész – legalább 8 karakter, különben nem menti, üzenet: `M77`), `rights*<slot>=admin|editor|user`,
`permissionsUser=<slot>` után `rReadPermission=<id>`, `rWritePermission=<id>`,
`pRead/pWritePermission`, `swHit/swPressPermission`, `fRead/fWritePermission`
(**billenők**: mindegyik az adott elem jogát *invertálja*; index 1-alapú, PCA 1 = 2001,
FET 1 = 101), `clearPermission=<slot>`, `fillPermission=<slot>` (a slot minden jogát
törli / megadja, és egyben kiválasztja a slotot). A kiválasztott slot jogtérképe
visszaolvasható: 4.x-en a fejléc nélküli `reqUserpermissions.js`, Due-n a `/userpermissions`
oldal var-blokkja (`relayReadPermission=[…]`, `pcaWritePermission=[…]` stb., 1/0 elemenként)
— billentés előtt olvasd ki, és csak az eltérőket küldd (a hosszkorlátot ld. fent).

Hálózat **[4.x]**: `n_host=<név>`, `n_eth_pri=<0|1>`, `n_wifi_mode=<0|1|2>` (ki/STA/AP),
`n_sta_ssid`, `n_sta_pw`, `n_ap_ssid`, `n_ap_pw`, `n_ap_ch`, majd `NetApply=1`
(azonnali alkalmazás) és/vagy `NetSave=1` (mentés). A socket-kímélő kapcsolók
(`n_svc_app`, `n_svc_mdns`) szintén **[4.x]**.
A szerviz-AP kapcsoló (`n_svc_ap`, billenő; állapota a `/network` var-blokkjában `nsvc_ap`) **[4.18]** Optán,
**[4.30.9+]** GIGA-n is: WiFi KI módban LAN-link nélkül (kb. 10 mp) a vezérlő a beállított AP-t nyitja
(`n_ap_ssid`/`n_ap_pw`, 192.168.3.1). GIGA **[4.30.9+]**: kábel nélkül a felhő/NTP/DNS a kliens-kapcsolaton (STA)
megy; DHCP-tartalék fix címen, ha a fix gateway nem felel, a vezérlő magától új DHCP-t kér (eseménynapló
`System,ETH-REINIT,cause=8`).
Üzembe helyezés kijelző nélkül **[4.41+]** (GIGA, Opta; mind **érték**-szemantikájú, nem billenő):
`n_sta_ipm=<0|1>` = a kliens (STA) IP-kiosztása (0 = DHCP, 1 = fix IP az `n_sta_ip*i` / `n_sta_mask*i` / `n_sta_gw*i` /
`n_sta_dns*i` oktettekből; a régi `n_sta_dhcp` billenő megmaradt). Fix címnél, ha az átjáró kb. 12 mp alatt nem felel
ARP-ra, a vezérlő abban a futásban DHCP-vel csatlakozik újra (eseménynapló `System,StaStatic,fallback-dhcp`), a mentett
beállítás nem változik. `n_beacon=<0|1>` = IP-jeladó: indulás és címváltás után 15 percig (admin-jelszó nélkül
folyamatosan) `myIO_<IP>_<név>` nevű, nem csatlakoztatható WiFi-hálózat jelzi a vezérlő címét (eseménynapló
`System,Beacon,on|off|fail`). `n_mdns_lw=<0|1>` = socket nélküli mDNS-válaszoló a WiFi-n (Optán a LAN-on is): a vezérlő a
`myio-<név>.local` (és a külön megadott `<host>.local`) névre felel. A `/network` var-blokkjában: `nsta_ipm`, `nbeacon`,
`net_beacon` (a most sugárzott név, üres = nem sugároz), `nmdns_lw`, `net_mdnslw` (a válaszolt név `.local` nélkül, üres =
nem fut), `net_dhcpname` (a routernek küldött DHCP-név, `myio-<név>`). A `net.jsn` új kulcsai: `beacon`, `mdns_lw`.
A STA energiatakarékos módját a vezérlő kikapcsolja (kisebb késleltetés). Soros `?radio.`: `staDhcp= staFb= dhcpName= pm=
mdns=<be>/<fut> q= a= ann= beacon=<be>/<fut>`.

A Due-n **[3.12.6+]** ugyanez a két socket-kímélő kapcsoló `AppServer=1` /
`Mdns=1` néven megy (billenő logika, admin szint — a Beállítások oldal Haladó
szekciójának pipái küldik). Perzisztencia: EEPROM 87/88; kiolvasatlan (255)
állapotban automatikus alapérték — W5500-on BE, régi W5100/W5200-as (DUEDIN 3.2
előtti) vezérlőn KI, mert a 4 hardveres socketen könnyen leakasztják a chipet.
Bekapcsolás azonnal érvényes; az app-szerver KIkapcsolása után a listener-socket
újraindításkor szabadul fel.

Socket manager **[4.x]**: `n_sm_<szolg>=<maszk>` – szolgáltatásonkénti
interfész-maszk, ÉRTÉK-szemantikával (bit0=LAN, bit1=WiFi-STA, bit2=WiFi-AP;
bejövőnél a két WiFi-bit együtt jár, kimenőnél az AP-bit tiltott). Szolgáltatások:
`n_sm_app` (app843), `n_sm_mdns`, `n_sm_bcast` (broadcast+NTP), `n_sm_blink`
(BroadLink), `n_sm_mqtt`, `n_sm_out` (Shelly + myIO Link: a KÖZÖS kimenő
socketen osztoznak, ezért egy maszk), `n_sm_cloud` (a cloud-kliens **és** a
broker.new auto-fetch — mindkettő a cloud saját socketjén megy).
A firmware minden állítás után sanitizál (HTTP nem maszkolható; WiFi-n a HTTP
mellett max. 1 bejövő szolgáltatás). Perzisztencia a `net.jsn` `sm_*` kulcsaiban,
azonos sorrendben; érvénybe lépés `NetApply=1`-gyel futásidőben vagy restart után.

Rendszer (admin): `Restart=1`, `SensorBackup=1`, `SensorRestore=1`; **[3.12+ / 4.x]** `OtaCheck=1`
(a feltöltött OTA-csomag telepítése, ld. 6.); **[4.x]**: `RestorePrevious=1`, `RdpLock=1` (végleges!), `LogDrain=1`; **[4.5.9]** `LogRet=1`
(QSPI log-retenció kényszerített menete: kártya nélküli módban a 30 legrégebbi napi log törlése, a válasz `message`-ben).

Shelly (`sh_*`), myIO Link (`ml_*`), univerzális szenzor (`u_*`, `dpo_*`) parancsok
**[4.x]**: ld. 8., 10. fejezet és a `usensor.json` leírását.

## 5. Állapot-lekérdezés — JSON végpontok (`GET /<nev>.json`)

Mindegyik `Content-Type: application/json`-nal válaszol. A `d_` előtag (vagy `?desc=1`)
a `description` (név) mezőket is beleteszi — nevekre elég egyszer, induláskor lekérdezni.

| Végpont | Tartalom |
|---|---|
| `sens_out.json` | **Ajánlott poll-végpont**: minden kimenet + szenzor, minimál mezőkkel |
| `f_sens_out.json` | Ugyanaz teljes mezőkészlettel |
| `d_sens_out.json` | + nevek (induló lekérdezéshez) |
| `sens_IO.json` / `f_` / `d_` | **[4.3.12+/3.12.7+]** = sens_out + `inputs` (bemenet-állapotok) |
| `inev.json` | **[4.27]** bemenet-események gyűrűje: az utolsó 16 gombnyomás sorszámmal (`?since=<sorszám>` = csak az újabbak; ld. 5.1) |
| `output.json` / `d_output.json` | Relék + PCA + PWM + csoport + védelem + csatoló |
| `relay.json` / `d_relay.json` | Csak relék |
| `pca.json` / `d_pca.json` | Csak PCA-csatornák |
| `groups.json`, `prot.json`, `joiner.json` | Csoportok / védelem-párok / csatoló-párok |
| `sensor.json` / `d_sensor.json` | Hőmérők, páraszenzorok, fogyasztás, SDM |
| `info.json` | Eszköz-azonosítás (ld. 5.2) |
| `slots.json` | **[4.30.6/3.12.48]** Slotok: aktív és indító slot, a slotok neve, a bejelentkezett fiók user-slotja (csak admin/editor; ld. 5.1) |
| `usensor.json` | **[4.x]** Univerzális szenzorok + DewPoint-kimenet (nem user-szint) |
| `shelly.json`, `shellyscan.json` | **[4.x]** Shelly-nyilvántartás / -keresés (nem user-szint) |
| `link.json`, `linkscan.json` | **[4.2+]** myIO Link nyilvántartás / keresés (nem user-szint) |
| `sysdiag.json` | Rendszer-diagnosztika pillanatkép (3.12-től; Due-n szűkített kulcskészlet; nem user-szint; ld. 5.3) |
| `prog.json` | **[4.10+]** Program-motor: programok állapota + élő lokális változók + Flow-globálisok + trace (`?since=<tseq>`; editor-jog; ld. 10/G) |
| `ai.json` | **[4.11+]** MIA öntanuló réteg: konfig + zónánként tanult értékek (editor-jog; ld. 10/H) |

### 5.1 Mezőjelentések

**relays** — kulcs: 0-alapú index, értéke objektum:

```json
{"relays":{"0":{"id":1,"description":"Nappali lámpa","state":1,
  "inverse":0,"alarm":0,"justOn":0,
  "timer":120,"timerActive":1,"timerRemain":47,
  "delay":0,"delayActive":0,"delayRemain":0,
  "sensor":3,"sensorON":210,"sensorOFF":220}}}
```

- `id` — elem-ID (1-alapú); `state` — 0/1.
- `timer`/`delay` — beállított másodpercek; `*Active`/`*Remain` — futó visszaszámlálás.
- `sensor` — termosztát-aktivátor ID (0 = nincs; >100 = pára; 300+ = usensor).
- `sensorON`/`sensorOFF` — BE-/KI-küszöb ×10 fixpontban. BE<KI = fűtés-logika, BE>KI = hűtés.
- Minimál (`sens_out.json`) módban csak `id`, `state` (+ ami feltétlenül kell).

**PCA** — mint a relays, plusz: `"id":2001+index`, `"turnOFF"` (MIN-szint), `"turnON"`
(MAX-szint), `"fade"`, `"speed"`, `"mixer"`, `"pwm"` (1 = dimmer-mód). Az aktuális szint
0–255 skálán értendő.

**group** — `"id":501+index`, `"state"` (számított: minden tag be?), `"pullUP"`,
`"elementN"` mezők a tagok elem-ID-jeivel.

**protection / joiner** — `{"0":{"element0":<ID>,"element1":<ID>},...}` párok.

**sensors** — vegyes lista: hőmérők (`id` = EEPROM-ID, `temp` **×100**, pl. `2612` = 26,12 °C;
a −5500…12500 tartományon kívüli érték, pl. `12700` / `-12700`, hibajel), páraszenzorok
(`id` = 101+, `hum` ×10), impulzus-mérő (`id`:200, `imp`), SDM (`id`:201–206, `act`).
A termosztát-küszöbök (`sensorON`/`sensorOFF`) ezzel szemben ×10-esek: a 21,5 °C-os küszöb `215`.

**inputs** **[4.3.12+ / 3.12.7+]** — a fizikai bemenetek (nyomógombok/kapcsolók)
pillanatnyi állapota: `{"0":{"id":1,"state":0},...}`. **CSAK a `sens_IO.json`-család
adja** (`sens_IO.json` / `f_sens_IO.json` / `d_sens_IO.json` = a megfelelő sens_out
+ ez a szekció) — a sűrűn pollozott `sens_out.json` szándékosan változatlan, hogy az
appok forgalmát ne növelje; akit a bemenet is érdekel, a sens_IO-t kérje. `id` =
bemenet-sorszám (1-alapú, mint a setup Bemenetek-fül), `state` = 1, ha a bemenet
éppen zárva/nyomva (az NC-inverzió után értendő logikai állapot). Nem-minimál módban
(`f_`/`d_`) plusz mezők: `enabled` (a bemenet engedélyezett-e), `nc` (alaphelyzetben
zárt kontakt). A `d_sens_IO.json`-ban `description` is (a bemenet neve). A szűrés a
kapcsoló- (`S`) jogosultsággal megy — jog nélküli bemenet ki sem megy. Régebbi
firmware-en a sens_IO végpont nem létezik. Fontos: a 2 mp-es poll a rövid gombnyomást
elkaphatja vagy sem — az `inputs` állapot-megjelenítésre való, esemény-számlálásra nem.

**inev** **[4.27]** — bemenet-**események** (`inev.json`), a „nyomd meg a gombot” tanuláshoz:
`{"inev":{"seq":57,"n":16,"ev":[{"n":56,"id":5,"e":"H","age":1240},{"n":57,"id":5,"e":"P","age":310}]}}`.
A vezérlő az utolsó `n` (16) gesztust tartja egy gyűrűben, sorszámmal: `seq` = az utolsó esemény sorszáma
(bootkor 0-ról indul), az elemekben `n` = sorszám, `id` = bemenet (1-alapú), `e` = `H` rövid nyomás / `P` hosszú
nyomás (még nyomva) / `R` elengedés hosszú nyomás után, `age` = ennyi ms-mal a lekérdezés előtt történt.
`inev.json?since=<sorszám>` csak az annál újabbakat adja — így két lekérdezés között egy rövid koppintás sem
vész el (a gyűrű méretéig). Ha `seq` kisebb a kliens utolsó sorszámánál, a vezérlő közben újraindult. A
gombszimuláció (`s_hit` / `s_press` / `s_release`) és a kijelző bemenet-próbája is eseményt ad; a letiltott
bemenet nem. Szűrés: a kapcsoló- (`S`) jogosultság — jog nélküli bemenet eseménye ki sem megy (a sorszám attól
még lép). Minden jog-szint kérheti, felhőn át is (10/C).

**slots** **[4.30.6/3.12.48]** — a mentés-helyek (`slots.json`), külső kliensnek (pl. a myIO Stúdió „Mentés / betöltés”
menüjének): `{"slots":{"act":0,"boot":0,"me":0,"list":[{"n":0,"d":"alap"},{"n":3,"d":"Nyár"}]}}`. `act` = az aktív
slot (ide mentenek a beállító oldalak mentés-gombjai; a `lo_all` és a `sav_all` átállítja), `boot` = az indító slot
(ezt tölti be a vezérlő újrainduláskor), `me` = a bejelentkezett fiók user-slotja (`0` = a fő admin, aki minden elemet
lát — nála a `protection` szekció teljes), `list` = a létező slotok (`slot_<n>` mappák) a nevükkel (`slo_desc.xml`; üres =
nincs neve). Csak admin és editor kérheti (más jognál 404); felhőn át nem. Régebbi firmware-en a végpont nincs (404):
ott a slotok létezése a fájlkezelő listájából (`fm.json?dir=/`) látszik, a nevük és az aktív / indító slot nem.

### 5.2 `info.json`

```json
{"info":{"serial":"G400-...","version":"4.3.0","name":"Nappali",
 "RQ":64,"SQ":64,"PCAQ":32,"SHQ":32,"SENQ":100,
 "CPU":"GIGA","fw_date":"...","reset_cause":0,"chipid":"...",
 "bootloader":"prod","rdp":1,"rollback":0,"uptime":12345,"api":3}}
```

Eszköz-felderítésre és képesség-ellenőrzésre való: a kliens innen tudja meg a
darabszámokat (`RQ`, `PCAQ`, …), a verziót és az API-szintet. A myIO-eszközök hálózati
keresése = `GET /info.json` végigpróbálása a /24 tartományon. A `bootloader`, `rdp`,
`rollback` (és az `m4*` diag-) mezők **[4.x]** — a kliens itt se számítson fix kulcskészletre.
**[4.42.9+]** `"https":443` (0 = nincs HTTPS, pl. TLS-indítási hiba), `"tls_spki":"<64 hex>"` (kulcs-pin, 2.3),
`"tls_exp":<Unix>` (az aktuális tanúsítvány lejárata). Régebbi fw-n a mezők hiányoznak.

**Talált I2C-bővítők [4.3.12+]:** `"pca_online":[0,1]`, `"pcf_online":[]`,
`"inp_online":[[0,1],[]]` — a boot-kori I2C-scan által MEGTALÁLT bővítők indexei.
`pca_online`: PCA9685 chip-indexek a kimeneti buszon — a chip `i` a PCA-csatorna
`16i+1..16i+16` tartományt (elem-ID `2001+16i`-től) hajtja; `pcf_online`: kimeneti
PCF8574-ek; `inp_online`: bemeneti PCF-bővítők multiplexer-csatornánként (belső
tömbönként egy csatorna). Amelyik index hiányzik a listából, azt a bővítőt az eszköz
nem látta a buszon — a kliens ebből jelezhet hiányzó/hibás modult. **Fontos:** a
bemenet-számozás CÍM-alapú (a PCF `k` indexe a `64·mux + 8k + 1 .. +8` bemeneteket
adja), és a bemeneti bővítő báziscíme DIP-kapcsolós — a kiosztás LYUKAS is lehet
(pl. `[[0,1,4,5,6,7]]`: belső bemenetek a 0–1-en, a bővítő a 4–7-en, a 2–3 üres).
Az EXT32 BE (4 PCF) csak FÉL-BUSZRA jumperelhető: bemenet 1–32 (idx 0–3) vagy 33–64
(idx 4–7); az M0 alsó felére tett bővítő a vezérlő beépített 0–1-es PCF-jét
felülírja (a belső 16 bemenet ilyenkor megszűnik). A mezők a 4.3.12+ / 3.12.7+
firmware-ben léteznek.

**QSPI-őr mezők [4.4.3+]:** `"qhealth":1`, `"qheal":0`, `"eepbak":1` — a belső
QSPI-tároló boot-kori írás-visszaolvasás próbájának eredménye. `qhealth`: 1 = a
`/user` kötet írható, 0 = tartós írás-hiba (a beállítások nem menthetők —
szerviz/újraformázás szükséges); `qheal`: 1 = ezen a booton öngyógyító
újraformázás történt (a config az SD-kártyáról állt vissza); `eepbak`: 0 = nincs
`eeprom.bak` a rejtett rendszer-köteten, 1 = van, 2 = az EEPROM-kép ezen a booton
a mentésből állt vissza. (A mentés szándékosan NEM az SD-kártyán él — az
EEPROM-kép hozzáférési adatokat tartalmaz.) A flottakezelő
(`myio_fleet_giga.py status`) e mezők alapján riaszt.

**Jogszint-mező [4.5+ / 3.12.15+]:** `"right":1` — a LEKÉRDEZŐ (bejelentkezett) fiók
jogszintje: 0 = admin, 1 = editor, 2+ = user, 255 = nincs auth-kontextus.
A kliens ebből dönthet, hogy felkínálja-e az editor-jogú parancsokat (pl.
`g_ON`/`g_OFF`) — a mező hiánya (régi fw) esetén a jogszint ismeretlen, a
kliens ne tételezzen fel semmit (a szerver a jog nélküli parancsot úgyis
eldobja).

### 5.3 `sysdiag.json`

Rendszer-diagnosztika pillanatkép a `/sysdiag` weboldalhoz. A 3.12 (Due) firmware-ben a
kulcskészlet szűkebb: `up`, `reset`, `tracelive`, `loops`, `loopmax*`, `ramfree`, `rammin`,
`link`, `reinits`, `reinitc`, `reaped`, `i2c`, `sock` — az alábbi teljes készlet **[4.x]**. **Kérés-vezérelt gyűjtés:**
a firmware nem futtat háttér-mintavételezőt — a grafikonok történetét a kliens építi
(1 lekérdezés = 1 oszlop). Ajánlott poll: 1 Hz. A lekérdezés bejegyzi a hívó IP-jét
(keepalive ~6 s); ha egy ideig senki nem kérdezi, a gyűjtés magától megszűnik. Nem
user-szintű (távoli IP-ket mutat), a `/network`-höz hasonlóan editor/admin jog kell.

```json
{"up":12345,"reset":0,"crashphase":0,"tracelive":21,"grptrace":"00000000","loops":1480,
 "ramfree":312000,"rammin":277000,
 "m4alive":1,"m4btn":1284,"m4to":0,"m4crc":0,"m4gap":0,"m4dup":0,"m4bad":0,
 "link":1,"rssi":0,
 "sock":[[23,80,"192.168.1.31",52880,100], ...8db],
 "outq":[[0,0,0],[0,0,0]],
 "qspit":16384,"qspif":4700,"sdok":1,"sdt":31166976,"sdf":16000000,
 "viewers":1,"pollhz":1,"wanthr":0,"authfail":0,"authlock":0,"authrej":0}
```

- `up` uptime (s), `reset` reset-ok (ld. `info.json` `reset_cause`), `crashphase`/`grptrace`/`tracelive` crash-nyomkövetés, `loops` loop/mp.
- `ramfree`/`rammin` szabad SRAM most / min. watermark (**bájt**). **[4.26.2]** a `rammin` a boot óta mért valódi
  mélypont; 4.26.1-ig 8196-ról indult, és csak ez alá esve íródott felül (GIGA / Opta: gyakorlatilag mindig 8196).
- `m4*` az M4 társmag gombszkenner-diagja (ld. `info.json` `m4btn`…). [4.5.7] `m4snap`: hányszor jött RÉGI (rövidebb) elrendezésű M4-pillanatkép, amit az M7 előtag-módban fogadott el (>0 = az M4-image lemaradt az M7 mögött, M4-flash javasolt; a gombok ettől még mennek); `m4snapbad`: értelmezhetetlen méretű, eldobott pillanatképek. Naplósor az első eszlelésnél: `System,M4-SNAPSHOT,size=,expected=`.
- `link` W5500 link (1=UP, 2=DOWN, -1=nincs HW), `rssi` WiFi jelerősség (dBm, 0=n/a).
- `wmode` WiFi mód (0=OFF, 1=STA, 2=AP), `wup` STA csatlakozva (0/1), `apup` AP aktív (0/1), `wip` STA IP-cím. **WiFi per-socket kijelzés NINCS**: az mbed LWIP nem tesz ki HW-regisztert/PCB-listát, ezért a WiFinél csak link/RSSI/IP érhető el (a web-UI RSSI-trendgrafikonként mutatja).
- `wsock`/`wsockmax` a WiFi LWIP **socket-mérleg**: lefoglalt / max 4 (a teljes WiFi-stack limitje). `wsvc` a lefoglalt szolgáltatások portjai (pl. `[80]` = HTTP, `[80,843]` = HTTP+app); az AP-DHCPd nem port-alapú, azt a kliens az `apup`-ból teszi hozzá. A szabad hely (max−lefoglalt) marad a bejövő kapcsolatoknak és a kimenőknek. mDNS/UDP a WiFin sosem fut (LAN-only), így nem terheli.
- `sock` a 8 hardveres socket `[SnSR, helyi port, "távoli IP", távoli port, busy%]`. A `busy%` a **mért** kihasználtság: a SockMon 20 Hz-es mintavételéből az utolsó teljes másodperc foglalt-hányada (ugyanaz a mérés, amit a fleet kap; a LISTEN definíció szerint 0%). A mintavétel a `/sysdiag.json` pollra indul, és ~6 s poll-hiány után magától leáll — így a fleet soros `?sockmon.` streamje és a web azonos, közvetlenül összevethető számokat ad.
- `outq` a kimenő HTTP-slotok `[state,kind,ms]` sora (Shelly, Link; **[4.4.1]**-től
  harmadik elemként a webhook `[state,slot,ms]`).
- `qspit`/`qspif`/`sdt`/`sdf` QSPI- és SD-kapacitás (**KiB**), `sdok`=1 ha van kártya (cache-elt, ~5 s).
- `viewers` az aktív (poller) nézetek száma, `pollhz` a mért aggregált lekérdezési ráta — a UI ezekből figyelmeztet, ha több nézet terheli a vezérlőt.
- `authfail` / `authlock` / `authrej` **[3.12.28 / 4.16.1+]** bejelentkezés-fék (ld. 2.1), boot óta: számolt (különböző) rossz jelszavak / indított IP-zárak / zár alatt elutasított kérések. Zárindításkor naplósor: `System,AUTH-LOCK,<ip>,<s>s`.
- `ntp` **[3.12.35, csak Due]** időszinkron-mérés: `[utolsó eredmény, hány mp-e, OK-k, SD-kihagyások, válasz nélküli szinkronok, hatályos eltolás (óra), dst_now]`; az eredmény 0 = még nem volt, 1 = OK, 2 = SD-művelet közben hívódott (2 s múlva magától újra), 4 = két próbára sem jött NTP-válasz (amíg még sosem sikerült: 30 s-ról duplázódó, max 600 s újrapróba; utána 600 s; siker után 1 óra). A 4.x-en ugyanez a soros `?time.` parancsban látszik.
- `loopmaxph` **[3.12.18]** a boot óta leghosszabb kör **leghosszabb lépésének** fázisa (fázis-lépésmérés; korábban a kör utolsó fázisát mutatta, ami BroadLink mellett mindig 20 volt; a 4.x-ben nincs `loopmax*`). `stepmax`/`stepmaxph` **[3.12.18 / 4.5.2]** a boot óta mért leghosszabb egyetlen fázis-lépés (ms) és fázisa. Az eseménynapló `LOOP-STALL` sora is ezt a fázist írja, `step=<ms>` mezővel; a 3 s-nál hosszabb, vagy eldobott chunk miatt bontott HTTP-kiszolgálásról `HTTP-SLOW,<ip>,<ms>ms,<bájt>B,drop=<n>,<url>` sor készül **[3.12.19 / 4.5.2]** (`drop`>0: a válasz csonkán lett lezárva, a kliens újrapróbál).

### 5.4 `/metrics` — Prometheus-scrape **[4.4.1]**

Prometheus-stílusú szöveges pillanatkép (`text/plain; version=0.0.4`) a sysdiag-
adatokból — hosszú távú history-hoz (Grafana) az eszköz semmit nem tárol és semmit
nem kezdeményez: a Prometheus-szerver kérdez le (`scrape_interval: 30s` ajánlott),
auth a szokásos web-userrel (basic auth; nem user-szintű jog kell).

Metrikák: `myio_build_info{version}`, `myio_uptime_seconds`, `myio_loops_per_second`,
`myio_reset_cause`, `myio_crash_phase`, `myio_ram_free_bytes`, `myio_ram_min_bytes`,
`myio_m4_alive` + `myio_m4_*_total`, `myio_eth_link`, `myio_wifi_rssi_dbm`,
`myio_wifi_sockets_reserved`, `myio_socket_state{sock}`, `myio_socket_busy_ratio{sock}`
(a SockMon mért %-a; ritka scrape-nél az utolsó élő mintaablak — trendre való),
`myio_outq_state{cli="shelly|link|webhook"}`, `myio_webhook_sent_total`/`_fail_total`,
`myio_storage_kibibytes{vol,kind}` (cache-elt; első betöltés után jelenik meg),
`myio_usens{ch}` (×10→tizedes; csak élő csatorna), `myio_thermo_celsius{id}` (1Wire).

`# HELP/# TYPE` sorok szándékosan nincsenek (flash-takarékosság) — a scrape enélkül
is működik. Scrape-config minta:

```yaml
scrape_configs:
  - job_name: myio
    metrics_path: /metrics
    scrape_interval: 30s
    basic_auth: { username: user, password: pass }
    static_configs: [ { targets: ['192.168.1.50'] } ]
```

## 6. Fájlok, naplók, OTA

Minden ebben a fejezetben: **editor/admin** szint — KIVÉVE a `users/` fát (lásd 6.1).

- `GET /<útvonal>` — statikus fájl a belső flash-ről (SD-kártya tartalék); a Due-n
  közvetlenül az SD-kártyáról. MIME kiterjesztésből: `.js .json .jsn .css .csv .htm .html .ico .xml`.
  **[4.26.2]** user-jogú (2) fióknak **404**: a `prog/` fa, a `..`-t tartalmazó út, és minden `.jsn`
  beállítás-fájl (jelszót / kulcsot hordozhatnak: `mqtt.jsn`, `net.jsn`, `shelly.jsn`, `link.jsn` …), kivéve a
  `js/`, `htm/`, `dict/` és `users/` alatti fájlokat. A vizsgálat nem kis-nagybetű-érzékeny, és az SD-kártyás
  tartalékra is érvényes. Admin / editor: változatlan. (4.26.1-ig a user-jogú fiók ezeket olvashatta.)
- `GET /<útvonal>?v=<webRev>` **[3.12.5+ / 4.3.10+]** — ugyanaz a fájl, **cache-bélyeggel**. A
  `?v=` jelenlétében a válasz `Cache-Control: max-age=31536000, immutable`, enélkül
  `Cache-Control: no-cache`. A bélyeg értéke a lap fejlécében kiadott `var webRev`
  (a `/js` és `/htm` tartalmából — fájlnév + méret + időbélyeg — számolt 32 bites
  hash). A web-UI betöltő-lánca ezzel bélyegzi a saját URL-jeit: amíg a web-fájlok
  nem változnak, a böngésző a cache-éből dolgozik; bármely fájl változásakor a
  bélyeg és így az URL is más lesz, tehát garantáltan újratölt. A bélyeg minden
  fájlkezelő-írás után újraszámolódik. **A query-t a fájlnév-keresés levágja**, tehát
  tetszőleges elérési út bélyegezhető.
- `GET /~q/<útvonal>` **[4.x]** / `GET /~sd/<útvonal>` — explicit belső flash / SD-kártya
  (a Due-n csak SD van, `~q` nincs). **Figyelem:** a `~q/` út a `?query`-t NEM vágja le
  (a fájlnév részének venné → 404) — ide cache-buster helyett `Cache-Control: no-store` kell.
- A statikus és a PUT-útvonalat a firmware **nem URL-dekódolja** → fájl- és mappanév csak
  ASCII-biztos karakterekből álljon (`A–Z a–z 0–9 . _ -`).
- `PUT /<útvonal>` (vagy `/~q/`, `/~sd/`) — fájl-feltöltés, `Content-Length` kötelező.
  Válasz: `200 … OK <byteszám>`. Hiba **[4.42.8+]**: `507 … ERR write rx=<fogadott>` (írási hiba /
  betelt kötet), `503 … ERR nocard rx=` (nincs SD-kártya / nem csatolt kötet), `400 … ERR incomplete rx=`
  (a törzs nem érkezett meg), `500 … ERR open rx=` (a fájl nem nyitható). Hibánál a csonka fájl
  **törlődik**, és a firmware a törzs maradékát végigolvassa (a kliens szabályos választ kap). Régebbi
  firmware és a Due: `500 … ERR rx=<fogadott bájt>`, a csonka fájl megmaradhat. A válasz-törzs mindig
  `OK`/`ERR`-rel kezdődik. Az írás **nem atomikus** (előbb töröl, aztán ír). Mappák: a 4.x a hiányzó
  köztes mappát **létrehozza** (QSPI és SD is, mérve 4.42.8-on); a Due-n előbb `fm_mkdir` szintenként.
- Fájlkezelő műveletek (a paraméterek URL-kódolhatók, a firmware dekódolja; `vol=q` belső
  flash **[4.x]**, `vol=s` SD-kártya):
  - `GET /fm.json?vol=&dir=/út` → `{"path":"/út","total":KiB,"free":KiB,"entries":[{"n":"név",
    "s":bájt,"d":0|1,"t":"ÉÉÉÉ-HH-NN óó:pp"}, …],"ok":1}` (a Due nem ad `total`/`free`-t; a `t`
    hiányozhat). Hibák: `{"ok":0,"err":"nocard"}` (nincs SD), `{"ok":0,"err":"denied"}` (jog),
    `{"ok":0}` (nem mappa / nem létezik).
  - `GET /fm_del?vol=&f=/út` — fájl vagy ÜRES mappa törlése → `{"ok":1|0}`; QSPI-n a `slot_0`, a
    boot-slot és egy gomb/időzítő által hivatkozott slot védett: `{"ok":0,"err":"slotprotected"}`,
    ill. `{"ok":0,"err":"slotref","src":"<hivatkozó>"}`.
  - `GET /fm_mkdir?vol=&d=/út` → `{"ok":1|0}`; `GET /fm_ren?vol=&from=/a&to=/b` (kötetén belül) →
    `{"ok":1|0}`; `GET /fm_cp?src=q:/a&dst=s:/b` (fájl vagy teljes fa, kötetek között is
    **[4.x]**; önmagába másolás tiltva) → `{"ok":1|0,"files":n,"bytes":n}` (a Due csak `{"ok":…}`-t ad).
  - **Due (3.12+):** ugyanezek a végpontok megvannak (`_FileMan.ino`), de csak az SD-kötettel és
    `vol` paraméter nélkül (`fm.json?dir=`, `fm_del?f=`, `fm_ren?from=&to=`, `fm_mkdir?d=` —
    szülőkkel együtt —, `fm_cp?src=s:/a&dst=s:/b` csak fájlra), plusz `GET`/`PUT /~sd/<út>`.
    User-szintű (2-es) fióknak a Due-n egyik sem érhető el.
- `GET /fm_sync[?op=sd|sdweb|adopt]` **[4.4.3]** (admin/manager) — QSPI→SD tükör
  indítása (`sd` = konfig, `sdweb` = konfig + htm/js webfák, `adopt` = idegen
  kártya örökbefogadása: mirror.tag írása) és állapot-lekérdezés (op nélkül csak
  státusz). Válasz: `{"run":0|1,"phase":n,"web":0|1,"copied":n,"deleted":n,
  "bytes":n,"card":0|1,"tagged":0|1,"own":0|1,"owner":"serial","cur":"útvonal"}`
  (`own`/`owner` **[4.30.7]**: a `mirror.tag` gazdája ez az eszköz-e, ill. a gazda
  sorozatszáma; ismeretlen formátumú tagnál `"?"`). A tükör csak egészséges
  (`qhealth=1`) és provisionalt QSPI-ról fut; tag nélküli, configot hordozó
  kártyához védelemből nem nyúl, és **[4.30.7]** más eszköz tagjével jelölt kártyára
  sem ír magától (`adopt` a saját sorozatszámra írja át a tagot). A bootkori
  SD→QSPI visszaállítás (szűz QSPI) ettől független.
- `GET /forcefm` — mindig a firmware-be égetett (flash-beli) recovery-fájlkezelőt
  adja, a tárolón lévő `js/fm.js` meglététől függetlenül (üres/sérült
  tárolónál is használható a web-UI feltöltésére). **[4.x]**: a `GET /fm?rec=1`
  ugyanezt teszi.
- **Naplók**: napi CSV-k — sima fájlként letölthetők. Útvonalak (`ÉÉHHNN` = a vezérlő helyi
  dátuma): `ev_log/e_ÉÉHHNN.csv` eseménynapló, `c_log/c_…` fogyasztás, `sdm_log/s_…` SDM-mérő,
  `t_log_<N>/t_…` 1Wire-hőmérő (N = szenzor-index), `h_log_<N>/h_…` páratartalom,
  `u_log_<N>/u_…` univerzális szenzor **[4.x]**. **[4.x]**: a naplók SD-elsők (kártya nélkül a
  belső flashre kerülnek). Az NTP-szinkron ELŐTTI sorok 1970-es dátummal egy külön fájlba
  kerülnek: `ev_log/e_2260101.csv` **[4.x]** (az évszám kódolása miatt), ill. `ev_log/e_700101.csv`
  (Due). Sorformátum: **[4.x]** `<szint>,ÉÉÉÉ/HH/NN óó:pp:mm,<forrás>,…`, Due-n szint nélkül
  `ÉÉÉÉ/HH/NN óó:pp:mm,<forrás>,…`. **[4.x]**: `ev_log`-ot tartalmazó
  útvonal lekérése előbb kiüríti a RAM-puffert, tehát mindig friss.
  **[4.x]**: az `ev_log/` CSV **első oszlopa a naplószint** (`E`=ERROR, `I`=INFO,
  `D`=DEBUG); a régi (3.x) szint nélküli sorokat a webes nézet is helyesen
  jeleníti meg (az oszlop-felismerés automatikus). Szint szerint `grep`-pel szűrhető.
- **Naplószintek (soros)** **[4.x]**: a soros kimenet szintezett `[ERROR]`/`[INFO]`/`[DEBUG]`
  előtaggal. Kapcsolás soros parancsból (EEPROM-ban megőrizve): `log` (állapot),
  `log err`, `log info`, `log debug` (a `log debug` = a régi `serial debug`).
- **OTA** **[4.x]**: 1) `PUT /MYIO_UPD.BIN` (kombinált csomag), 2) `GET /command:OtaCheck=1` →
  az eszköz újraindul és frissít, hiba esetén automatikusan visszaáll.
  `GET /command:RestorePrevious=1` = kézi visszaállás.
- **OTA – letöltési sáv** **[4.42.10+, GIGA/Opta]**: a belső tároló (QSPI) új felosztása: OTA-partíció (P2) 3 MB +
  egy 2 MB-os, fájlrendszer nélküli **letöltési sáv**. A `PUT /MYIO_UPD.BIN` és `PUT /MYIO_NEW.BIN` (QSPI-útvonal,
  `~sd/` előtag NÉLKÜL) ide kerül, nem a `/user` kötetre: a fájlkezelőben nem jelenik meg, a `/user` telítettsége nem
  akadályozza, és ~8× gyorsabb (Opta LAN-on 1,2 MB ~22 s; korábban ~140 s). A kliens oldalán semmi nem változik
  (ugyanaz az URL és válasz). Korlát: 1 984 KB (fölötte `507 ERR write`, a törzs végigolvasva). A feldolgozás eredménye
  a sáv állapota (`?ota.`: „feldolgozva” / „HIBÁS”); a régi `MYIO_OK.BIN` / `MYIO_BAD.BIN` / `MYIO_UPD.OK` / `.BAD`
  másolat a `/user`-en megszűnik. A `~sd/` útvonal (GIGA, fizikai SD) változatlan.
  **Egyszeri átrendezés:** a 4.42.10 az első olyan induláskor, amikor nincs függőben lévő frissítés, átírja a
  felosztást (a felhasználói fájlok, a beállítások és a fiókok nem mozdulnak; a P2 újraformázódik). Ára: ennél az egy
  frissítésnél a GIGA-n nincs visszaállítási kép (`RestorePrevious`), a következő frissítéstől újra van. Az átrendezés
  áramszünet ellen védett (a felosztás-táblát induláskor helyreállítja). Az eredmény a `System,BOOT,…` eseménysorban:
  `QSPI-LAYOUT=1` (kész) vagy negatív hibakód.
- **OTA (Due)** **[3.12+]**: 1) `PUT /~sd/MYIO_NEW.BIN` (az SD gyökerébe), 2) `GET /command:OtaCheck=1`
  (admin; soros párja `!ota check.`). A csomag eszközre szól: a chip-ID-hez kötött, titkosított,
  HMAC-cel aláírt (64 B fejléc `MYIO`, formátum 1 — a GIGA-csomag 2/3); a fleet-eszköz készíti,
  nyers Arduino-BIN-t a vezérlő nem fogad el. Bank0-ról futva azonnal a Bank1-be telepít
  (~10–20 s, a válasz csak utána jön), majd újraindul; Bank1-ről futva csak átadja a gyári
  (Bank0) firmware-nek, ami induláskor telepít (két újraindulás). Az SD-n hagyott `MYIO_NEW.BIN`-t
  minden induláskor is feldolgozza. Eredmény az SD-n: siker → `MYIO_OK.BIN`; elutasítva (sérült,
  más eszköznek készült, rossz kulcs) → `MYIO_BAD.BIN`, a futó firmware marad. Eszközkulcs nélküli
  (nem fleet-buildelt) firmware a csomagot az SD-n hagyja, és nem telepít. Visszaállás-parancs
  nincs, de régebbi verzió csomagja is telepíthető (nincs downgrade-tiltás). A Due `info.json`-jában
  nincs `uptime` (az újraindulást a `sysdiag.json` `up` mezője mutatja); `bank`: 1 = OTA-image fut,
  0 = gyári (USB-n égetett) firmware; `chipid` = a csomag cél-azonosítója.

### 6.1 `users/` fa — user-jogú fájl-hozzáférés (app-profilok) **[4.x]**

A mobil-/PWA-app a kezelőpult-elrendezéseket a szerver tárhelyére menti:
`users/<login>/dash/<név>.json` (belső flash/QSPI). Hogy ehhez ne kelljen
editor-jog, a **user (2-es) szintű** fiók a fájl-végpontok egy szűkített
részhalmazát is használhatja:

- `PUT /users/<saját login>/...` — írás KIZÁRÓLAG a saját mappa alá
  (a `<login>`-t a firmware a Basic-hash-ből dekódolja és egyezteti);
- `GET /fm.json?vol=q&dir=/users...` — a TELJES `users/` fa listázható
  (családi profil-tallózó: más user mentése is betölthető), máshol `denied`;
- `GET /fm_mkdir?vol=q&d=...` — `/users` gyökér vagy a saját mappa/al-mappái;
- `GET /fm_del?vol=q&f=...` — csak a saját fájában;
- statikus `GET` (fájl-letöltés) minden bejelentkezett szintnek eddig is járt.

SD-kötet (`vol=s`, `~sd/`) és `..`-t tartalmazó útvonal user-joggal tilos.
A PUT-útvonalat a firmware nem URL-dekódolja → a fájlnév csak ASCII-biztos
karakterekből álljon (`A–Z a–z 0–9 . _ -`). Editor/admin szintre a fenti
szűkítés nem vonatkozik. A Due-n (3.12+) a fájlkezelő-végpontok megvannak (ld. 6.),
de CSAK editor/admin joggal — a user-szintű `users/` kivétel ott nincs, ezért a dash-export
user-fiókkal a Due-n nem elérhető (az app verzió szerint kapuzza).

### 6.2 Heti ütemezés (időzítő): `timer.csv`

Az Időzítő oldal (`/timer`) bejegyzései a `timer.csv` fájlban vannak; `GET /timer.csv` (néhány száz bájt, a
vezérlőnek nem kell átalakítania). Ugyanezeket az adatokat a `/timer` oldal JS-tömbökként is kiadja (`timerId`,
`timerMonth`, `timerDay`, `timerHour`, `timerMinute`, `timerDays`, `timerEvent`, `timerEventParam`,
`timerSunrise`, `timerSunset`), a bejegyzések nevével együtt (`relay_description`, `PCA_description`,
`group_description`, `slot_description`) — böngészőből ez a legegyszerűbb forrás.

A fájl **oszlopos**: minden sor EGY mező, vesszővel elválasztva az összes bejegyzésre, azonos sorrendben
(az *i*-edik bejegyzés = minden sor *i*-edik értéke). Üres ütemezésnél a fájl hiányozhat (404).

**Óraugrás [4.42.3+, GIGA/Opta]:** a vezérlő percváltáskor értékel (`TimerTick`, `_Timer.ino`; Flow: az idő- és nap-indítók). Ha
az óra ELŐRE ugrik 2–11 percet (NTP-igazítás, kézi óraállítás), a kimaradt percek eseményei sorban, pótlólag lefutnak
(`System,TimerCatchUp,<n>` – mindig naplózva); kis VISSZAugrásnál semmi nem fut kétszer; nagyobb ugrásnál (nyári / téli idő,
órák) nincs pótlás, de a következő esemény újraszámolódik (4.42.2-ig ilyenkor a „következő esemény” beragadt, és másnapig egyik
időzítő sem futott). A vezérlő órája a 4.42.3-tól a fő órajelről (mbed::Timer) jár, nem a `millis()`-ről (az Optán az ~3,5 %-ot
késett). Soros `?time.`: a pótolt percek és a nagy ugrások száma.

| Sor | Mező | Értékek |
|---|---|---|
| 1 | azonosító | a bejegyzés belső sorszáma (a lista sorrendje ettől független) |
| 2 | hónap | 1–12; `80` = „-”, `90` = „mind” (mindkettő: bármelyik hónap) |
| 3 | nap | 1–31; `80` / `90` = bármelyik nap (csak akkor számít, ha a hét napjai = 0) |
| 4 | óra | 0–23; `80` = „-”, `90` = „mind”: ≥ 80 = minden órában |
| 5 | perc | 0–59; `80` = „-”: a megfelelő órában minden percben újra lefut |
| 6 | a hét napjai | bitmaszk: `64` hétfő, `32` kedd, `16` szerda, `8` csütörtök, `4` péntek, `2` szombat, `1` vasárnap; `0` = nincs heti szűrő, ilyenkor a hónap + nap dönt |
| 7 | esemény | `0` nincs · `2`/`3` relé BE/KI · `6`/`7` csoport BE/KI · `15`/`16` kimenet (PCA) BE/KI · `4`/`5` FET BE/KI (régi hw) · `1` slot betöltése (minden) · `8` általános · `9` szabályzó · `10` kapcsolók · `11` csoportok · `12` relék · `13` védelem · `14` kimenetek · `17` E.Menedzser (slot-részbetöltés) · `18` SG-Ready mód **[3.12.9+ / 4.4.2+]** |
| 8 | paraméter | relé: 1–64; csoport: 1–20 (a firmware +500-zal érti); PCA: a csatorna sorszáma 1-től (1 = a 2001-es elem); slot: a slot száma (mint a `lo_all=<slot>`-ban); SG-Ready: 1–4; `80` = nincs megadva → a bejegyzés nem fut |
| 9 | napkelte | `0` nincs; `1` napkeltekor (**[4.3.8+]**: + eltolással); `2` **[4.3.8+]** napkelte ELŐTT |
| 10 | napnyugta | mint a napkelte; nap-módban az óra/perc mező az eltolás (a `80`/`90` = 0 perc) |

Példa: `relay_description[3]` = „konyha lámpa”, és egy bejegyzés oszlopa `…,90,90,6,30,124,2,3,0,0` (azonosító
után hónap = mind, nap = mind, 6:30, hétfő–péntek = 64+32+16+8+4 = 124, esemény 2 = relé BE, paraméter 3) =
hétköznap 6:30-kor bekapcsolja a 3-as relét. Írás a `/timer` oldal űrlapján át (a fájl kézi szerkesztése nem ajánlott).

## 7. Soros protokoll (fejlesztéshez/diagnosztikához)

Keretezés: `?parancs.` = olvasás, `!parancs.` = írás/művelet (a `.` zárja a keretet) —
mindkét firmware-ben azonos. Minden 4. fejezetbeli webes parancs sorosan is megy
admin-jogon: `!r_ON=5.`, `!PCA*2001=128.` stb. Hasznos olvasások: `?ip.`, `?time.`,
`?fr.` (szabad RAM); **[4.x]**: `?m4.` (gomb-processzor állapota; **[4.22.1]** + „loop:” sor = az M4 ciklusideje a két `?m4.` közti ablakban: kör-átlag/max µs, boot óta max, a gombszkenner és a buszkiszolgálás max futása, 10 ms feletti körök száma – `getLoopStat` RPC, régi M4-en „n/a”), `?shelly.`, `?link.`,
`?usensor.`, `?wifiscan.`; **[4.18+]** `?radio.` (WiFi/LAN rádió-állapot: konfigurált és futó
mód, STA/AP, valódi link, IP, RSSI; Optán a rádió-politika belső állapota), **[4.18.5+]** a `?time.`
az utolsó NTP-próba eredményét is kiírja (`ntp=` 1 OK / 2 SD-tranzakció / 3 nem nyílt socket /
4 nincs válasz, `if=LAN|STA`, mp); **[4.18.9+]** utána `tz= dst_auto= dst_now= tzclk=` (az órára
ráállított teljes eltolás), **[3.12.35+ Due]** `ntp= ok/sd/fail= tz= dst=<auto>/<most>`. **Figyelem:** a `?netwifi.` NEM csak olvas — újra alkalmazza
(újrahúzza) a WiFi-beállítást. Műveletek: `!sync time.`, `!ethernet init.`, `!ota check.`,
`!sensor backup.`; **[4.x]**: `!ap on.` / `!ap off.`, `log err/info/debug`; **[4.18+]**
`!svcap on.` / `!svcap off.` (Opta szerviz-AP kábel nélküli bootnál, mentéssel). A `.` keret-zár
miatt pontot tartalmazó érték (pl. `Okoslak.hu` SSID) sorosan NEM küldhető — ilyenkor HTTP.
**[4.10+]** Program-motor: `?prog.` (státusz-dump: pool, programonként állapot/ciklus/futások/
max µs/hibaszöveg + lokális változók), `!progreload*<id|0=mind>.`, `!progrun*<id>.`,
`!progen*<id>*<0|1>.` — ld. 10/G.
**[4.32 / 3.12.51+]** Fiók-visszaállítás: `!format admin.` = CSAK az első (admin) fiók áll vissza
(név `admin`, jelszó a gyári; a többi fiók marad), `!format users.` = minden fiók, elemjog és
**[4.x]** minden Cloud-párosítás törlődik, az admin a gyári jelszóra áll (korábban a `format users`
a neve ellenére csak az admint állította vissza). **[4.32+]** `?fpw.` = a gyári admin-jelszó és
állapota (`fpw: <jelszó> (admin gyari|modositva)`) — CSAK USB-n, hálózaton nem olvasható. A gyári
jelszó 4.32-től eszközönként egyedi (első bootkor generált, 8 karakter), a 3.12-n és 4.32 előtt `admin`.
**[4.39+]** Az eszközönkénti gyári jelszó megszűnt (`?fpw.` nincs): visszaállítás után az admin-jelszó „nincs beállítva”,
és az első megnyitáskor kötelező megadni (a firmware-be épített Első beállítás lap; `POST /firstsetup`, csak helyi címről).
`POST /firstsetup` törzse (`application/x-www-form-urlencoded`): `t=<a lapba írt egyszeri jel>&a=<urlenc base64("admin:<jelszó>")>`
`&p=<urlenc új AP-jelszó>` (az `a` / `p` a szükséges részek szerint), **[4.41+]** és nem kötelezően `&ws=<urlenc házi WiFi neve>`
`&wpw=<urlenc jelszava>` (üres = nyílt hálózat, különben 8–63 nyomtatható ASCII; a név legfeljebb 32 bájt): ekkor a vezérlő
STA-módra vált DHCP-vel, és futásidőben újrahúzza a hálózatot. Válasz: `OK` vagy `ERR <kód>` (13 = hibás hálózatnév, 14 = hibás
WiFi-jelszó). A lap a hálózatlistát (`NETS`) csak a vezérlő saját WiFi-jén át kapja; a `/network` var-blokkja `net_scan` néven
adja (a saját AP utolsó indítása előtti szken, erősség szerint, legfeljebb 12 név).
**[4.41.1+]** HÁZI WIFI-PRÓBA A SAJÁT AP MELLETT: ha a `ws` a vezérlő saját WiFi-jén át jön, a mentés után az AP **fent marad**,
és mellette csatlakozik a STA (nincs futásidejű újrahúzás); közben a rádió-felügyelet (Opta rádió-politika, GIGA failover /
szerviz-AP) áll. Végpontok (admin-fiók, csak futó próba alatt; különben a kérés a szokásos úton megy tovább):
`GET /fsstatus` → `{"st":<1 vár|2 csatlakozik|3 fent|4 nem sikerült|5 vége>,"r":<1 fent|-1 nem látható|-2 nem sikerült|-3 nincs cím>,"n":<kör>,"ip":"a.b.c.d","dt":<ms>}`;
`POST /fssta` `t=<jel>&ws=..&wpw=..` (csak `st=4` után; új adatokkal újra, hibakódok mint fent);
`POST /fsdone` `t=<jel>` (befejezés: újraindulás a mentett beállítással); `POST /fsskip` `t=<jel>` (a házi WiFi kimarad: a próba
előtti WiFi-beállítás vissza, újraindulás). A POST-okhoz helyi `Host` és a lap jele kell (`ERR 12` / 403), `a` / `p` nem járhat
bennük (`ERR 1`). A próba 3 perc `/fsstatus` nélkül vagy 15 perc után magától befejeződik (újraindulás); futó próba alatt a
`/network` alkalmazása is újraindulást kér. A saját AP az első beállítás előtt (nincs admin-jelszó vagy gyári AP-jelszó) a
legerősebb környező hálózat csatornáján indul. Soros `!fsprobe.` = próba a futó AP mellett a mentett STA-adatokkal (szerviz;
kiírja a jelet). evlog: `System,FirstSetup,sta-ok,<cím>|sta-fail|sta-notfound|sta-noip|end-done|end-skip|end-idle|end-timeout`.
Amíg nincs megadva, az `admin`/`admin` nem belépés: minden API-hívás **403**-at kap (`myIO: the admin password is not set …`).
A vezérlő saját WiFi-hálózatának gyári jelszava (`myio12345`) ugyanígy csak az első csatlakozásig él: az AP-n át addig csak az
Első beállítás lap érhető el. `?auth.` = állapot jelszó nélkül (`auth: admin=beallitva|NINCS BEALLITVA ap=beallitva|GYARI`).
A fiók-visszaállítások az AP-jelszót nem törlik; a gyári AP-jelszó csak a `!rm netjsn.` után jön vissza.
**[4.42.2 / 3.12.53+]** `!format net.` = hálózat gyári alapra + újraindítás (1,5 s): LAN DHCP-próba, DHCP nélkül a gyári fix cím
`192.168.1.170` / `255.255.255.0` / átjáró `192.168.1.1`; **[4.x]** WiFi ki (kábel nélkül szerviz-AP), IP-jeladó + mDNS be, az
AP-jelszó MARAD (= a kijelző „Hálózat alapra” gombja és az Opta USER gomb 5 s hálózati része); DUE-n a slot `globals.xml`
`ip0..3` / `gw0..3` / `sn0..3` mezői + az app-port (843) és az mDNS kapcsolója „auto” (EEPROM 87/88 = 255). A fiókokhoz nem nyúl.
evlog: `System,NetReset,<serial|display|button>`. **[4.42.2+]** a kijelző / Opta-gomb hálózati visszaállítása is mindig a
`192.168.1.170`-et adja tartaléknak (4.41-en a vezérlő akkori címe maradt). **[3.12.53+]** DUE-n a `!format admin.` /
`!format users.` is naplóz (`System,USERS,reset-admin|reset-all,<serial|display>`; `display` = a kijelző-portról jött keret).
(`?` + `.` = parancslista, csak dev-bootloaderen.)

## 8. Shelly-webhook (az egyetlen auth-mentes végpont) **[4.x]**

A Shelly-eszközök hívják vissza a myIO-t; token védi:

```
GET /shellyhook?t=<8 jegyű token>&sw=<bemenet-index>&ev=<H|P|R>   ← gomb-esemény
GET /shellyhook?t=<token>&sen=<usensorID>&val=<érték>             ← szenzorérték (float, ×10-ként tárolódik)
```

**[4.42.9+]** A webhook a HTTPS-es firmware-en is a **80-as porton** marad (a Shelly Gen1 csak http-t tud); a 80 minden
más kérésre csak átirányít.

Válasz: `200 OK` / `403 DENIED`. Csak olyan `sw`-t fogad el, ami tényleg Shelly-hez van
kötve. A token a `shelly.json`-ban látszik, `sh_token=1`-gyel újragenerálható.

## 9. App-socket parancsok (port 843) **[−4.42.9 V4-en: megszűnt; DUE: marad]**

Autentikáció után (2.2) soronként:

- `?R` `?F` `?P` `?S` `?T` `?H` `?C` `?O` — tömör állapotsorok (típusbetű + elemenként
  1 karakter/érték). Relé-kódolás: `1`/`0` (be/ki, írható), `R`/`r` (csak olvasható),
  `w` (csak írható), `X` (nincs jog). FET/PCA: jog-betű + 3 jegyű érték.
- `?RD` `?FD` `?PD` `?SD` `?TD` `?HD` `?D` — nevek (description-ök).
- `?output.json`, `?info.json`, `?sens_out.json` stb. — az 5. fejezet JSON-jai
  **HTTP-fejléc nélkül**.
- Bármely más sor (pl. `PCA*2001=128` vagy `!...`) a teljes parancs-értelmezőre megy
  (= 4. fejezet).

## 10. myIO Link és UDP broadcast

- **Link** **[4.2+]**: a vezérlők egymást a szabványos végpontokon pollozzák (`/sens_out.json`,
  `/info.json`, `/d_sens_out.json`) Basic auth-tal — kliensként te is pontosan így tükrözhetsz.
  Konfigurálás `ml_*` parancsokkal, állapot a `link.json`-ban.
- **Broadcast**: ha engedélyezett, a vezérlő minden parancs-köteg után UDP-csomagot küld
  a `<szubnet>.255:17000` címre: `"<ip>&<reléállapotok>"` (RQ darab `0`/`1` karakter).
  Passzív, azonnali állapot-értesítésre használható; bemenő UDP-parancs **nincs**.

## 10/A. MQTT-publikálás **[4.3+ · DUE 3.12.31+]**

A vezérlő (ha az MQTT oldalon engedélyezve van) MQTT 3.1.1 kliensként csatlakozik a
konfigurált brókerhez (TLS: [4.4]). Két üzemmód: **folyamatos** (állandó kapcsolat +
keepalive + valós LWT; 1 socketet tartósan foglal) és **takarékos**
(connect→publish→clean disconnect az intervallum lejártakor vagy függő eseménynél;
nem foglal állandó socketet, az elérhetőség-jelzés közelítő). Alaphelyzetben
**publish-only**; a bejövő irányt (vezérlés + külső szenzorok) a **[4.5]** subscribe
szakasz adja lentebb — bekapcsolva a takarékos módot felülírja (tartós kapcsolat).
Témák (`<base>` alapértelmezése `myIO/<hosztnév>`):

**DUE (3.12.31+):** azonos topic-séma, Discovery és parancs-út (közös, bitre azonos
`mqtt_ha.cpp` + `mqtt_client.cpp`); `dev.mdl` = `Valet Due`. Nincs: TLS, takarékos mód,
`usens/*` és `mqsen` (külső szenzor), `exp/*`, hosztnevű bróker (a `mq_host` csak IPv4,
különben `host-not-ip` napló + max backoff). A kimenet-állapot (relé/PCA/FET) MINDEN
kapcsolási útról állapot-diffel (shadow) megy ki (nincs LogPush-esemény). Konfig: EEPROM
5964..6219 (nem `mqtt.jsn`; az `EepromFormat` törli); web-paraméterek a 4.x-szel azonosak
(`mq_*` + `MqttSave` + `MqttRediscover`), a hiányzók nem jönnek ki; képesség-változók a
/mqtt oldalon: `mq_redisc`, `mq_iponly`, `mq_nous`, `mq_sockwarn` (W5100-lap + app843/mDNS).
Bekapcsolt MQTT mellett a :80 listen-backlog 3 → 2. Soros: `?mqtt.`.

| Téma | Payload | Mikor |
|---|---|---|
| `<base>/status` | `online` / `offline` | csatlakozáskor / LWT (retained) |
| `<base>/relay/<1..RQ>` | `1` / `0` | változáskor + periodikusan |
| `<base>/pca/<n>` | `1` / `0` | változáskor + periodikusan |
| `<base>/fet/<n>` | `1` / `0` | változáskor + periodikusan |
| `<base>/button/<1..SQ>` | `H` / `P` / `R` | gomb-gesztuskor, kiosztatlan eseménynél is (sosem retained) |
| `<base>/sensact/<id>` | `1` / `0` | szenzor-aktivátor váltásakor |
| `<base>/temp/<eepromID>` | pl. `23.50` | periodikusan |
| `<base>/hum/<1..8>` | pl. `45.3` | periodikusan |
| `<base>/usens/<id>` | pl. `21.5` | periodikusan (típus a discovery-ben) — **[4.x]** |
| `<base>/sdm/<1..3>/power` | watt (egész) | periodikusan |

**Home Assistant Discovery** (kapcsolható): csatlakozáskor retained config-üzenetek a
`homeassistant/<komponens>/<node>/<objektum>/config` témákra; relé/PCA/FET →
`binary_sensor` (csak elnevezett elemek), hőmérő/pára/usens/SDM → `sensor` a típus
szerinti egységgel; **[4.16.2+]** `stat_cla` is: `measurement`, a kWh-usens (`sen_Type` 6)
`total_increasing` (HA hosszú távú statisztika + Energia-dashboard). A `dev.mdl` board-függő
(`Valet GIGA` / `Valet Opta` / `Valet Due`). Az értékek előjelhelyesek (−0,5 °C = `-0.50`; 4.16.2 előtt a −1…0
közötti értékek előjel nélkül mentek ki). Konfiguráció: gyökér `mqtt.jsn` (web: MQTT oldal, `mq_*` paraméterek
+ `MqttSave`); soros diagnosztika: `?mqtt.`.

**Web-paraméterek** (GET/POST param-út, pl. POST `info.json`; editor-jog; 4.x és DUE azonos nevekkel):

| Kulcs | Jelentés |
|---|---|
| `mq_en`, `mq_ret`, `mq_ha`, `mq_sub`, `mq_cmd`, `mq_chg_btn` / `mq_chg_out` / `mq_chg_act`, `mq_per_out` / `mq_per_tmp` / `mq_per_hum` / `mq_per_sdm`; **[4.x]** `mq_per_us`, `mq_eco`, `mq_tls` | **váltó (toggle)**: a küldött érték közömbös, minden előfordulás átbillenti a kapcsolót — a `mq_ha=1` a bekapcsolt discoveryt KI-kapcsolja |
| `mq_host`, `mq_user`, `mq_pw`, `mq_cid`, `mq_base`; **[4.x]** `mq_tkey` | szöveg |
| `mq_port`, `mq_qos` (`0`/`1`), `mq_pers` (5..65000 s), `mq_cslot` (parancs-user-slot) | szám |
| `MqttSave=1` | mentés + újracsatlakozás; addig a módosítás csak RAM-ban él (újraindításkor elvész) |
| `MqttRediscover=1` | HA discovery újraküldése újracsatlakozás nélkül |

Scriptből: előbb olvasd ki az aktuális állapotot (a `GET /mqtt` válaszának JS-változói:
`mq_en=…;`, `mq_ha=…;`, `mq_sub=…;` stb.), csak azt a kulcsot küldd, amelyiket **váltani**
akarod (egy kérésben egy kulcsot legfeljebb egyszer), a végén `MqttSave=1`. Lásd 12./6.

### MQTT subscribe — vezérlés + külső szenzorok **[4.5 · DUE 3.12.31+, a külső szenzorok csak 4.x]**

A `mq_sub` főkapcsolóval a kliens a CONNACK után feliratkozik (új állapot: `MQ_ST_SUB=7`),
és a kapcsolat tartósan nyitva marad. Clean session — minden reconnect újra-feliratkozik.

**Vezérlés** (`mq_cmd`; wildcard-feliratkozás QoS1-gyel):

| Téma (bejövő) | Payload | Hatás |
|---|---|---|
| `<base>/relay/<1..RQ>/set` | `1`/`ON`, `0`/`OFF`, `T`/`TOGGLE` | relé be/ki/váltás |
| `<base>/pca/<1..PCAQ>/set` | szám `0..255` (0=ki, 1..255=fényerő) vagy `ON`/`OFF`/`T` | PCA vezérlés |

A parancs a `mq_cslot` user-slot jogaival fut (`0` = admin; jog-megtagadás naplózódik).
Végrehajtás a közös parancs-diszpécseren (`r_ON=` / `PCA*<2000+id>=` alakra fordítva),
így a kapcsolás a state-topicon visszajelződik. Cmd-módban új kimenő téma:
`<base>/pca/<n>/bri` = 0..255 (a HA light fényerő-state-je), és a discovery a relét
`switch`-ként (+`cmd_t`), a PCA-t `light`-ként hirdeti (`bri_scl:255`,
`on_cmd_type:brightness`); **[3.12.34 / 4.18.8+]** a `PCA_PWM=0` csatorna (0/255) csak
ki-be `light` (nincs `bri_*` / `on_cmd_type`, ugyanaz a `uniq_id` – a HA helyben frissít),
és a `pca/<n>/bri` csak PWM-csatornára megy ki; mód-váltáskor a régi platform configja üres retained
üzenettel törlődik (tombstone).

**Termosztát / redőny / RGB** **[4.17+]** (cmd-módban; a Homey-app driver-modelljei).
Discovery: `climate` + `number` (hiszterézis), `cover`, `light` (rgb); publish-only módban a
configjuk üres retained (tombstone). Feliratkozás: `<base>/thermo/+/+`, `<base>/cover/+/set`,
`<base>/rgb/+/+` (QoS1; a két szintű utótag miatt a saját állapot-topic nem jön vissza).

| Téma | Irány | Payload |
|---|---|---|
| `<base>/thermo/<r\|p><n>` | ki | `{"cur":21.37\|null,"set":21.5,"hys":1.0,"mode":"heat\|cool","act":"heating\|cooling\|idle"}` |
| `<base>/thermo/<r\|p><n>/set` | be | cél °C (pl. `22.5`) → ON/OFF küszöb = cél ∓ sáv/2 (a sáv marad) |
| `<base>/thermo/<r\|p><n>/hset` | be | hiszterézis °C (0,1..10) → a közép marad |
| `<base>/cover/<p>` | ki | `opening` / `closing` / `stopped` |
| `<base>/cover/<p>/set` | be | `OPEN` / `CLOSE` / `STOP` (az ellenirány előbb ki) |
| `<base>/rgb/<g>` | ki | `{"state":"ON\|OFF","r":..,"g":..,"b":..,"bri":0..255}` (szín max-normálva) |
| `<base>/rgb/<g>/set` · `/cset` · `/bset` | be | `ON`/`OFF` · `r,g,b` · `0..255` |

Termosztát = elnevezett relé (`r<n>`) vagy nem-mixer, nem-PWM PCA (`p<n>`) `thermoActivator`
1..100 (DS18B20) vagy **[4.x]** 301..300+SENQ (usens, típus 1/4) forrással; a parancs a közös
diszpécseren `min_temp_ON*`/`max_temp_OFF*` ill. `PCA_temp_MIN*`/`PCA_temp_MAX*` alakban fut
(mint a Homey). Frissítés újracsatlakozás nélkül: `MqttRediscover=1` (a /mqtt oldal gombja;
discovery + teljes állapot-kép újra), valamint automatikusan 5 s-mal bármely `*_desc.xml`-írás
(átnevezés), `thermoActivator`/`PCA_thermoActivator`/`relayProtection`/`relay_group`/`u_en`/
`u_type`/`PCAMixer`/`PCA_PWM` után. Redőny = `relayProtection[p-1]` ([0] = FEL, [1] = LE). RGB = „RGB”-vel kezdődő
nevű csoport (`<g>` = csoport-sorszám), R/G/B betűvel kezdődő nevű PCA/FET tagjai (fade-id
4001+/201+ is). A szabályzó által **közvetlenül** kapcsolt relé állapota 4.17-től azonnal
kimegy a `relay/<n>` topicon (relé-shadow; korábban csak a periodikus körrel); ugyanígy a
PCA be/ki, a csak értékben változó PCA fényereje (`pca/<n>/bri`, pl. csúszka vagy fade) és a
ráépülő RGB-állapot legfeljebb 250 ms-on belül, a FET be/ki is. **[3.12.34 / 4.18.8+]** Ezek az
élő állapot-üzenetek (parancs-echo, esemény, kimenet-shadow) a (re)discovery ALATT is mennek
(korábban egy nagy ház ~20 s-os újra-discoveryje alatt vártak).

**Külső MQTT-szenzorok** **[4.x]** (kötés-tábla, gyökér `mqsen.jsn`, slotszám: `MQSENQ`
build-define, alap 8, max 32): topic (pontos egyezés, max 64 kar.) + opcionális
top-level JSON-kulcs (max 24 kar.) + cél usens-slot (1..SENQ). Az érték
`SenSetValue()`-val íródik (x10 fixpont; `ON/true`→10, `OFF/false`→0), így az
aktivátor- (300+slot), failsafe- és napló-utak változatlanul működnek. Web-paraméterek:
`mqs_t<slot>=`, `mqs_k<slot>=`, `mqs_i<slot>=` (0 = leválasztás; kötés = a cél-szenzor
auto-enable); a `MqttSave` a `mqtt.jsn` + `mqsen.jsn` + `usensor.jsn` hármast menti és
újracsatlakozik. Konfig-kulcsok a `mqtt.jsn`-ben: `sub`, `cmd`, `cslot`. Diagnosztika:
`?mqtt.` → `sub= cmd= cslot= subph= den= cmdrx= senrx= last=`; RX-plafon 768 bájt/csomag
(a nagyobb csomag drain-nel eldobódik).

## 10/B. Ledszalag (WS2812) **[4.3.4+]**

A D26–D33 lábak DHT-csatlakozói ledszalag-kimenetté konfigurálhatók (LEDSTRIP_PLAN.md).
Lábmód: **EEPROM 99** bitmaszk (bit i = IO(i+1) csatlakozó LED-módban), restart-kötött. A `ledstrip.jsn` `s<i>` kulcsai is IO-indexűek (s0=IO1). Minden más
konfig a gyökér **`ledstrip.jsn`**-ben (mentés: `ls_save`).

**Esemény-ID (bemenet/időzítő/parancs):** `3100 + (IO−1)×100 + program`
(IO=1..8 az alaplapi csatlakozó: IO1=D32, IO2=D33, IO3=D30, IO4=D31, IO5=D28, IO6=D29, IO7=D26, IO8=D27; program=1..32; program=0 = a teljes szalag KI).
Egy ID toggle-ként működik: első hívás BE (fázisgép: bekapcsolás→futás), második KI.
Külön szegmensű programok egymás mellett futnak; átfedő indítás leváltja a régit.

**HTTP-paraméterek** (GET/POST param-út, auth kell; élőben érvényesülnek):

| Kulcs | Jelentés |
|---|---|
| `led_ev=<ID>` | esemény-szimuláció (a Teszt gomb is ezt küldi) |
| `led_p*<prog>=<mező>,<érték>` | program-mező élő állítása (mező-index: 0=fx 1=sp 2=bri 3=int 4=den 5=len 6=pal 7=dir 8=c1 9=c2 10=a 11=b 12=bm 13=bfx 14=bd 15=km 16=kfx 17=kd 18=offp; **[4.5]** 19..22=g0..g3 játék-gomb, 255=nincs) |
| `led_pnm*<prog>=<név>` | program neve (max 15 kar.) |
| `led_n*<pin>=<db>` | LED-szám (restart-kötött) |
| `led_t*<pin>=<típus>` | chip-típus (0=WS2812/GRB; RGBW rezerv) |
| `led_mask=<maszk>` | lábmód-bitmaszk → EEPROM 99 + M58 üzenet (restart!) |
| `led_en=1` | ledszalag-funkció ki/be (toggle, élő) |
| `ls_save=1` | mentés a gyökér ledstrip.jsn-be |
| `led_teach*<prog>=<szerep>` | **[4.5]** gomb-betanítás: a következő fali gombnyomás (10 mp-en belül) a szerephez rendelődik; szerep=0..3, minden más érték = teach-megszakítás |

**`GET /ledfx.json`** – effekt-leírók: `{"ledfx":{"q":18,"fx":[{"k":"fire","o":0,"p":"pal,sp,bri,int"},…,{"k":"pong","o":0,"p":"sp,bri,int,len,c1,c2","g":"l,r"},…]}}`
(`k` = effekt-kulcs, `o` = one-shot, `p` = használt paraméterek; **[4.5]** `g` = játék-szerepek CSV,
csak játék-effektnél). A web-UI ebből generálja a vezérlőket – új effekt/játék webmódosítás
nélkül jelenik meg.

**`GET /ledgame.json`** **[4.5]** – játék-gomb állapot:
`{"ledgame":{"teach":<prog|0>,"role":<szerep>,"gsw":[[g0,g1,g2,g3]×32]}}` (`teach` = épp betanítás
alatt álló program vagy 0; `gsw` = programonként a 4 szerep kapcsoló-indexe, 255=nincs). A /ledstrip
oldal a Tanít gomb alatt 500 ms-onként pollozza. Amíg egy játék-program példánya fut, a betanított
kapcsolók eseményei a játékhoz mennek (a normál hit/press/release akció és a napló-push elnyomva);
leállás/eviction/idle-auto-stop (5 perc) után automatikusan visszaállnak.

**`sens_out.json`** – új `led` blokk (csak ha van aktív szalag):
`"led":{"l_3100":{"state":1,"prog":2,"n":60},…}` (kulcs = a szalag ID-bázisa).

**Soros (bench):** `?led.` = állapot-dump (mód/LED-szám/példányok/frame-idő);
`!led_ev=3101.` = esemény-szimuláció; a fenti `led_*` kulcsok `!kulcs=érték.` formában
is mennek a soros param-úton.

## 10/C. myIO Cloud — aláírt parancs-csatorna **[4.4]**

A vezérlő (ha a /cloud oldalon engedélyezve van) állandó, **mindig-TLS** MQTT-kapcsolatot
tart a myIO Cloud brókerrel (pinnelt EC P-256 bróker-kulcs, BearSSL; plaintext-ág nincs).
A user-brókeres MQTT-kliens **mellett** fut (dual; egyszerre csak Ethernet-egress mellett —
Wi-Fi-n a user-MQTT élvez elsőbbséget). Témák (`<devId>` = gyári sorozatszám sanitálva,
fallback: chip-UID hex):

| Téma | Irány | Tartalom |
|---|---|---|
| `myioc/<devId>/cmd` | app→eszköz (sub, QoS1) | aláírt parancs-keret (lásd lent) |
| `myioc/<devId>/pair` | app→eszköz (sub, QoS1) | párosítás-keret, csak nyitott ablakban |

**Párosító QR (v4, [4.5]).** A rejtjelezett payload (`myioc://c?d=…`) mezői sorban:
`ver(1)=4 | keyId(1) | port(2 BE) | hostLen|host | devidLen|devid | labLen|label |`
`dp(64) | pt(16) | bkLen|bk(0|65) | auLen|appUser | apLen|appPass`.
A két záró mező **[4.5]** újdonság: az app bróker-belépője (per-eszköz `app-<serial>`
fiók). E nélkül az app névtelenül csatlakozna, amit az éles bróker
(`allow_anonymous false`) elutasít. A **parancs-jogot nem ez adja** — azt továbbra is
a párosításkor generált ECDSA-kulcs és a hozzárendelt user-slot dönti el. A v3 payload
(4.5 előtti firmware) továbbra is olvasható, üres belépővel.

| `myioc/<devId>/status` | eszköz→bróker (retained) | `online` / `offline` — LWT, **[4.5]** *és* szándékolt lezáráskor (kikapcsolás, bróker-váltás) kiadott búcsú-üzenet |
| `myioc/<devId>/evt` | eszköz→bróker | események (pl. `pair-ok:<keyId>`) |
| `myioc/<devId>/perm/<keyId>` | eszköz→bróker (retained) | a kulcs slotjának jog-leírója (lásd lent); **[4.25]** `"x":{"t":1,"cm":880,"ur":1\|2,"fw":"<verzió>"}` képesség-mező; **[4.27]** benne `"p":1` = aláírt feltöltés (`clput`); **[4.31]** `"w":1` = a webUI lapjai az olvasó-alagúton (főoldal, időzítő, chart, napló, Flow, Program, `req*.js`); **[4.31.1]** `"n":1` = a kulcs átnevezheti magát (`clname`) |
| `myioc/<devId>/perm/<keyId>/rsp` | eszköz→bróker | **[4.25]** a kulcsra titkosított válasz-chunkok: aláírt olvasás + parancs-nyugta (lásd lent) |
| `myioc/<devId>/stat` | eszköz→bróker (retained) | állapot-publikálás (későbbi kör) |
| `myioc/<devId>/aipair` | eszköz→bróker (NEM retained) | **[4.26]** rövid kódos AI-párosítás letétje, a szerver kulcsára titkosítva (lásd lent) |
| `myioc/vendor/msg` | gyártó→flotta (sub, QoS0, **retained**) | **[4.5]** gyártói csatorna — vendor-aláírt boríték (lásd lent) |

**Parancs-keret** (bináris, a `/cmd` payloadja):
`[ver(1)=2][keyId(1)][counter(4 BE)][cmdLen(2 BE)][command(N)][signature(64 = r||s)]` —
ECDSA P-256 aláírás a `SHA-256(ver‖keyId‖counter‖cmdLen‖command)` fölött a user
**telefonján tárolt privát** kulcsával; az eszköz a párosításkor kapott **publikus**
kulccsal ellenőriz. A `command` a nyers parancs-string (pl. `r_ON=5`), és a kulcshoz
kötött **user-slot jogaival** fut (CheckUserPermission változatlanul érvényes). Replay-védelem:
kulcsonként szigorúan monoton `counter` (floor QSPI-n, +64-es — **[4.25]** +1024-es — előre-ablakkal
perzisztálva). A `command` sapkája 192 bájt, **[4.25]** 880 bájt (a kliens a jog-leíró `x.cm` mezőjéből tudja).

**Foglalt parancsok** (nem jutnak a parancs-értelmezőbe): `clbye` — a keretet aláíró kulcs önmagát törli;
**[4.25]** `clget:<off>,<len>:<út>` — aláírt olvasás, lásd lent; **[4.27]** `clput:<off>,<total>:<út>` + újsor +
nyers adat — aláírt feltöltés, lásd lent.

**[4.25] Olvasó-alagút és parancs-nyugta** (`_CloudGet.ino`, `cloud_rsp.h`). A `/cmd`-re küldött
`clget:<off>,<len>:<út>` keretre a vezérlő a web-kiszolgáló **változatlan** kezelőjét futtatja a kulcs
user-slotjának jogaival, és a választ a `myioc/<devId>/perm/<keyId>/rsp` témán küldi vissza
(nem retained). `<off>` = az ablak kezdete, `<len>` = a kért hossz (0 = a legnagyobb ablak: GIGA 61 440,
Opta 12 288 bájt); a kliens a következő ablakot új kéréssel kéri.

- **Fehérlista (csak olvasó végpontok).** Bármely jog: `info.json`, a `sens_out`/`sens_IO` család,
  **[4.27]** `inev.json`, `fm.json` (user-jogú fióknak a saját `/users` fa). Editor: `usensor.json`, `sysdiag.json`, `metrics`,
  `flowtrace.json`, `prog.json`, `ai.json`, `shelly.json`, `shellyscan.json`, `alarm.json`, `link.json`,
  `linkscan.json`, `brstat.json`, `ledfx.json`, `dali.json`, `dmx.json`, `modbus.json`, `mbval.json`, és a
  beállító oldalak (`setup`, `output`, `input`, `pcaout`, `groups`, `broadlink`, `computherm`, `shelly`,
  `link`, `sensors`, `mqtt`, `ledstrip`, `sg`, `ai`, `alarm`, `expander`, `dali`, `dmx`, `modbus`, `knx`,
  `emanager`). Fájl: a statikus út (bármely jog, a `prog/` user-jognak tiltott), `~q/` és `~sd/` (editor).
  **[4.31]** a webUI többi lapja és adata is (távoli webUI; képesség: `x.w`). Bármely jog: `index` (a főoldal — az üres
  út nem kérhető), `chart`, `evlog`, `timer`, `dict`, `config` (user-jogú fióknak a `setup` is ezt adja), `reqDefault.js`,
  `reqTimer.js`, `reqIndex.js`, és az elemenkénti JSON-ok (`relay`, `pca`, `output`, `groups`, `prot`, `joiner`,
  `sensor` — `d_<név>.json`, `<név>.json`, `<név>.json?desc=0|1`). Editor: `sysdiag`, `flow`, `prog` (kikapcsolt funkció
  lapja 404), `load`, `save`, `reqGlobals.js`, `reqRelays.js`, `reqSensors.js`, `reqFET.js`, `reqSwitches.js`,
  `reqSlots.js`, `slots.json`, `ledgame.json`.
- **Felhőn át soha:** a `cloud`, `network`, `users`, `userpermissions` oldal, a `reqUserpermissions.js`, a fájlkezelő lapja (`fm`), az állapotváltó
  fájlkezelő-GET-ek (`fm_del`, `fm_ren`, `fm_cp`, `fm_mkdir`, `fm_sync`), a `.jsn` beállítás-fájlok
  (jelszót hordozhatnak; kivétel: `flows.jsn`), a `..`-t tartalmazó út, a rejtett rendszer-kötet.
- **Válasz-chunk** (a `/perm/<keyId>/rsp` payloadja):
  `[ver(1)=1][flags(1)][ctr(4 BE)][seq(2 BE)][salt(4 BE)] ‖ AES-256-GCM(K, nonce, plain) ‖ tag(16)`,
  `nonce = salt‖ctr‖seq‖00 00`, AAD = a 12 bájtos fejléc. `ctr` = a kérés számlálója (a válasz ezzel
  párosítható), `seq` = chunk-sorszám, `flags`: bit0 = jön még chunk, bit1 = a tartalom teljes HTTP-válasz
  (státuszsor + fejlécek + törzs), bit2 = parancs-nyugta. A 0. chunk nyílt szövege 10 bájtos fejléccel kezd:
  `[status(2 BE)][total(4 BE)][off(4 BE)]` (HTTP-szerű státusz; `total` = a teljes tartalom hossza).
  A plain chunkonként legfeljebb 800 bájt.
- **Kulcs:** `K = SHA-256("myIO-rsp1" ‖ X ‖ devPub(64) ‖ upub(64))`, ahol `X` az ECDH P-256 közös pont
  x-koordinátája (eszköz-privát × a kulcs publikus fele; a kliens a párosító link `dp` mezőjéből számolja).
  **Miért titkosított:** egy eszköz minden párosított kliense ugyanazzal a bróker-fiókkal olvas, a válasz
  viszont a kérő kulcs jogaival készül.
- **Parancs-nyugta:** minden végrehajtott aláírt parancsra egy chunk (bit2): `200` (+ a fw üzenete),
  `400` (a fw hibaüzenete), `403` (jog-megtagadás vagy felhőn át tiltott parancs).
- **Hibák:** `400` hibás kérés, `403` felhőn át nem elérhető, `404` nincs ilyen, `503` `busy` (egyszerre egy
  válasz készül) / `no memory`.

**[4.27] Aláírt feltöltés** (`_CloudGet.ino` `CloudPutRx`): a Flow-szabályok és a myIO Script programok mentése
felhőn át. A `/cmd` keret parancsa `clput:<off>,<total>:<út>\n<adat>` — a fejléc-sor (újsorig) után a keret többi
része nyers bájt (egy keretben a parancs-sapkáig, kb. 850 bájt adat); `<total>` a teljes fájlméret, `<off>` az
eddig elküldött hossz.

- **Csak két fajta út írható:** `flows.jsn` (legfeljebb 131 072 bájt) és `prog/<N>.txt` (N = 1…16, Optán 1…8;
  legfeljebb a program-forrás plafonja: 8192, Optán 4096 bájt). Minden más út `403` — a beállítás-fájlok, a
  web-fa és a fájlkezelő írása felhőn át nincs.
- **Jog:** a kulcs slotja legalább editor (a HTTP PUT szabálya); user-jogú kulcs `403`.
- **Sorrend és csere:** a darabok sorban jönnek (`off` = az eddig megírt hossz; `off` 0 új feltöltést nyit), a
  kliens a nyugtára vár a következő előtt. A vezérlő ideiglenes fájlba ír, és csak az utolsó darab után
  (`off` + hossz = `total`) cseréli a cél-fájlt egy átnevezéssel — a félbemaradt feltöltés a régi tartalmat nem
  rontja el (a HTTP PUT előbb töröl).
- **Nyugta** (a válasz-csatornán, bit2): `200` + az eddig megírt hossz (közbenső darab) vagy `OK <total>` (kész);
  `400` hibás keret, `403` jog vagy nem írható út, `409` `restart` (nem a várt darab: elölről), `413` túl nagy,
  `500` írás-hiba, `503` `busy` (egy másik kulcs éppen tölt).
- **Újratöltés:** a szokásos parancs a siker után: `flow_reload=1`, illetve `prog_reload=<N>`.
- **Képesség:** a jog-leíró `x.p` = 1. A kliens **csak** ilyen vezérlőnek küldhet `clput`-keretet: a 4.27 előtti
  firmware a keretet közönséges parancsként értelmezné.
- Eseménynapló: `System,CLOUD,put-ok|put-deny|put-fail,<slot>,k<keyId>,<út>`; soros `?cloud.`: `CLOUD-PUT` sor.

**[4.31.1] `clname:<név>`** — a kulcs a **saját** megjelenő nevét állítja (a vezérlő Cloud oldalának listája): legfeljebb 16
nyomtatható ASCII karakter, a `' " \ < > &` jelek nélkül; nyugta `200`, hibás (üres) névre `400 bad name`. Más kulcs nevéhez nem fér
hozzá. Képesség: a jog-leíró `"x":{…,"n":1}` mezője. A rövid kódos párosítás minden kulcsot „AI”-nak nevez — a csatlakozó (pl. a
myIO Server, `server.myio.hu`) ezzel azonosítja magát.

**[4.25] A felhős kulcs korlátai** (minden kulcsra, az appéra is): legfeljebb **editor** jog (admin jogú
slot kulcsa is editorként fut), és tiltott parancsnevek: felhasználók és jogok (`userName`, `pwd`, `rights`,
`new_userSlot`, `del_userSlot`, `permissionsUser`, `*Permission`), `cl_*`, `CloudSave`, `n_*`, `NetApply`,
`NetSave`, `lo_net`, `sav_net`, `ip`, `subnet`, `gateway`, `mac`, `ethernetInitTimer`, `OtaCheck`, `Restart`,
`RdpLock`, `RestorePrevious`, `ReInit`, `LogOut`; **[4.31]** a jelszót vagy tokent író `mq_pw`, `ml_pass`, `sh_pass`,
`sh_token` is (a `/cmd` aláírt, de nem titkosított — ezek helyben állíthatók). A tiltott név `403`-as nyugtát és `deny:`
eseményt ad.
Eseménynapló: `System,CLOUD,cmd-ok|cmd-deny|cmd-block,<slot>,k<keyId>,<parancs, 48 karakter>` (a jelszót
hordozó párok értéke kicsillagozva).

**[4.26] Rövid kódos AI-párosítás** (`_CloudSettings.ino` `CloudAiPairStart`, AI_SETUP_PLAN.md 4.). A hosszú
`myioc://c?d=…` link helyett a user egy 6 karakteres kódot ír be az AI (felhős MCP-connector) engedélyező oldalán.
Indítás: a kijelző pgCloud lapjának *Új kód* gombja (`!dt=1.`, *Mégse* = `!dt=0.`), a /cloud oldal `cl_aipair=1` /
`cl_aistop=1` paramétere (**csak admin**), vagy sorosan `aipair.` / `aipair=0.`. A vezérlő megkeresi az `ai`
login-nevű slotot, vagy létrehozza („AI”, **editor**, véletlen jelszó, minden elemre olvasás+írás), arra
párosítási ablakot nyit (5 perc, a licenc-limit érvényes), és 30 s-onként letétbe küldi:
`myioc/<devId>/aipair` = `[ver=1][0x41 'A'][devPub(64)]` ‖ `CloudRspSeal(K, flags 0, ctr 0, seq 0, salt, plain)`,
ahol `K = SHA-256("myIO-rsp1" ‖ ECDH(eszköz-privát, szerver-publikus).x ‖ devPub ‖ szerver-publikus)` (a 4.25-ös
válasz-csatorna KDF-je, a user-kulcs helyén a szerver statikus P-256 kulcsával), és
`plain = [kód 6 ASCII, Crockford base32: 0-9 A-Z I/L/O/U nélkül][ttl mp (2 BE)][a v4 párosító payload]` (bájtra
ugyanaz, mint a link tartalma, `CloudPairPayloadBuild`). A kód csak mutató: egyszer használható, az ablak
zárásával érvénytelen. A /cloud oldal `cl_ai='<állapot>,<hátralévő mp>,<kód>'` változója: 0 nincs, 1 él, 2
csatlakozott, 3 lejárt, 4 megszakítva. Eseménynapló: `System,CLOUD,ai-slot-new|ai-pair-start|ai-pair-ok|
ai-pair-expired|ai-pair-cancel,<slot vagy keyId>`. A `cl_*` név felhőn át tiltott, tehát AI-kódot csak helyben
(kijelző, web, soros) lehet kérni.

**Párosítás-keret** (a `/pair` payloadja, csak admin-nyitott 5 perces ablakban):
`[ver(1)=2][keyId(1)][upub(64)][mac(32)]`, ahol `mac = HMAC-SHA256(ptok, ver‖keyId‖upub)`
— a `ptok` a QR-ben kapott egyszeri token (felhasználás után törlődik). Siker: `pair-ok:<keyId>`
a `/evt`-n.

**QR/párosító-link.** Két formátum (az app mindkettőt érti):
- **v2 (nyílt, legacy):**
  `myioc://<host>:<port>/<devId>?v=2&k=<keyId>&dp=<eszköz-pubkey b64url>&pt=<ptok b64url>&u=<címke>&bk=<bróker pinnelt kulcs>`
  (a `bk` a terven felüli mező: az app ebből pinnel a TLS-hez).
- **v3 (rejtjelezett) [4.4]:** `myioc://c?d=<b64url( nonce(12) ‖ AES-256-CTR(payload) )>`.
  A firmware állítja elő (a `/cloud` http-oldalon a böngésző WebCrypto-ja nem elérhető).
  A `payload` kompakt bináris: `ver(1)=3│keyId(1)│port(2 BE)│hostLen(1)│host│devidLen(1)│devid│labLen(1)│label│dp(64)│pt(16)│bkLen(1)│bk(0|65)`.
  AES-256-CTR, 12 bájt TRNG-nonce, számláló 0-ról (BE). A `QR_OBF_KEY` be van **égetve a firmware-be és az appba** (`cloud_crypto.cpp` ⇄ `cloud_codec.dart`, bájtra azonos).
  **Figyelem — obfuszkáció, nem titkosság:** a kulcs minden példányban azonos, egy elszánt támadó kiszedi; célja, hogy a QR ne legyen generikus olvasóval „képeslapként" olvasható (host/devId/bk). A valódi hozzáférés-védelem a per-user bróker-ACL (backend-kör), az egyetlen kripto-titok a `ptok` (egyszeri, idő-ablakos). Az integritást a fenti pair-keret HMAC-ja és a parancs-ECDSA adja (ezért CTR auth-tag nélkül is elég).

**JS-változók a `/cloud` lapon — PROD/DEV kapu [4.5].** Gyári (prod) firmware
(`CFG_DEV_BUILD=0`) **nem küldi ki** az üzemeltetési adatokat: `cl_host`/`cl_user`/`cl_pw`/
`cl_tkey` üres, `cl_port=0`, `cl_bip='0.0.0.0'`, `cl_fb=[]`, és `cl_prot=1` jelzi a lapnak,
hogy „rejtve" sorokat rajzoljon szerkeszthető mezők helyett. Dev-buildben `cl_prot=0` és
minden kimegy. Ami prod-ban IS megy: `cl_en`/`cl_state`/`cl_devid`/`cl_devkey`/`cl_dpub`
(publikus kulcs), a kulcstábla és a párosítás-QR (`cl_blob`) — utóbbi szükségszerűen
tartalmazza a host+port+pinnelt kulcsot, mert az appnak abból kell csatlakoznia, ezért ez a
kapu **mélységi védelem, nem kriptográfiai határ**. **[4.6]** A bróker-provisioning
POST-mezők (`cl_host`/`cl_port`/`cl_user`/`cl_pw`/`cl_auser`/`cl_apass`/`cl_tkey`) prod-ban
**be sem fordulnak** — a belépő a gyártói beégetéssel érkezik, a rotáció/költözés útja a
`cl_bnew` (vendor-aláírt blob), ami mentőövként prod-ban is él, ahogy a `cl_en`, a
párosítás-műveletek és a `CloudSave` is.

**HTTP-paraméterek** (GET/POST param-út, editor-jog; élőben érvényesülnek):

| Kulcs | Jelentés |
|---|---|
| `cl_en=1` | Cloud-kliens ki/be (toggle, élő) |
| `cl_host=<cím>` / `cl_port=<n>` | bróker cím/port (alap: 8883) — **[4.6] csak dev-build** |
| `cl_user=` / `cl_pw=` | eszköz bróker-belépője — **[4.6] csak dev-build** |
| `cl_auser=` / `cl_apass=` | **[4.5]** app bróker-belépő (a párosító QR viszi tovább) — **[4.6] csak dev-build** |
| `cl_tkey=<b64url>` | pinnelt bróker-pubkey — **[4.6] csak dev-build** |
| `cl_plab=<név>` | a következő párosítás címkéje |
| `cl_pair=<slot>` | párosítás indítása a user-slotra (0 = admin tilos) |
| `cl_pairstop=1` | párosítási ablak zárása |
| `cl_krev=<idx>` | kulcs visszavonása/újraengedése (tábla-index!) |
| `cl_kdel=<idx>` | kulcs törlése (azonnal perzisztál) |
| `CloudSave=1` | mentés a gyökér cloud.jsn-be + újracsatlakozás |
| `cl_bnew=<b64url>` | **[4.4]** `broker.new` provisioning-blob feltöltése (vendor-aláírt bróker-cím-frissítés; sapka 1024 b64-karakter / 768 bájt raw) |
| `cl_vnack=<seq>` | **[4.5]** gyártói tájékoztató nyugtázása (a szalag elrejtése; csak a megjelenítést zárja le) |
| `cl_lic=<b64url>` | **[4.6]** licenc-blob beillesztése (vendor-aláírt 'L' boríték; devId-kötött, seq-floorral; prod-ban IS él — ez az offline út) |
| `cl_feat=<bit>` | **[4.28]** funkció helyi ki/be **váltása** (toggle; `<bit>` = a funkció bit-indexe 0..7 (a 7 = Inverter Menedzser, 4.42.4+), lásd „Funkció-jogok”); **csak admin**, azonnal perzisztál (EEPROM); amit a licenc nem tartalmaz, arra hiba („not in the license”) |

**broker.new blob** (`cl_bnew`; a kiadó-CLI a repo `broker_new.py`-a): `[ver=1][seq u32 BE]`
+ TLV-mezők (`[type u8][len u16 BE][body]`, ismeretlen type átugorható): `H` host, `P` port
(u16 BE), `K` pinnelt bróker-pubkey (nyers 65B `0x04||X||Y`), `C` credential
(`user\0pass` vagy claim-token), `A` app-credential (`user\0pass` — **[4.6]**, a párosító
QR-be megy tovább), `L` fallback-bróker-lista + záró 64 bájt ECDSA-P256
aláírás (nyers `r||s`, VENDOR-privkulcs; a fw a beégetett `VENDOR_EC_PUB`-bal ellenőriz).
A `seq` szigorúan monoton (a fw a `cloud.jsn` `bseq` mezőjében perzisztálja; `seq ≤ bseq`
= elutasítás). Válasz a message-bannerben: elfogadva / régi-seq / rossz-aláírás / üres.

**Gyártói csatorna** (retained, QoS0 — **[4.5]**; terv: `VENDOR_CHANNEL_PLAN.md`).
**[4.7] topic-séma** — 1 topic = 1 retained slot, ezért típusonként külön altopic
(élő lelet 2026-07-28: a közös topicon a 'B' és az 'N' kiszorította egymást):

| Topic | Retained lakó | Feliratkozás |
|---|---|---|
| `myioc/vendor/msg` | broadcast `N` tájékoztató | 4.5+ |
| `myioc/vendor/bnew` | broadcast `B` broker.new | **[4.7]** |
| `myioc/vendor/<devId>/msg` | célzott `N` (később `M`) | 4.6+ |
| `myioc/vendor/<devId>/lic` | célzott `L` licenc | **[4.7]** |

A fw-dispatcher **topic-agnosztikus** (a boríték-típus dönt), ezért a régi helyén
érkező `B`/`L` továbbra is feldolgozódik; a kiadó oldal (vendor_msg.py / licsend)
**átmeneti dual-publish**-sal mindkét topicra tesz, amíg a flotta a 4.7-es fw-re át
nem áll. NEM wildcard-feliratkozás (`vendor/#` a más eszközök célzott üzeneteit is
hozná)! Flotta-szintű **toló** út a `broker.new` húzó útjai mellé:
egyetlen publish minden eszközt elér, connect után azonnal. Boríték:
`[ver=1][type u8][seq u32 BE]` + TLV-mezők (`[fType u8][len u16 BE][body]`, ismeretlen
átugorható) + záró 64 bájt ECDSA-P256 aláírás (nyers `r||s`) — **ugyanaz a VENDOR-kulcs
és ugyanaz az ellenőrző út, mint a `broker.new`-nál**, tehát egy feltört bróker sem tud
hamis gyártói üzenetet küldeni (csak elhallgatni — ezért marad az auto-fetch a végső
mentőöv). Üzenet-típusok:

| `type` | Jelentés | Mezők |
|---|---|---|
| `B` | `broker.new` szállítása | `B` = a **teljes** broker.new blob (sima vagy obfuszkált) → a közös `verify → seq → apply` út |
| `N` | tájékoztató (a /cloud oldal szalagja + eseménynapló) | `S` súlyosság (u8: 0 info / 1 figyelmeztetés / 2 fontos), `E` lejárat (u32 BE unix; 0 = nincs), `T` `[tagLen u8][nyelv-kód][UTF-8 szöveg]` — **nyelvenként ismételhető**, `L` link (ASCII, csak `http(s)://`) |
| `L` | **[4.6]** licenc (`lic.jsn` + `lic/ack` nyugta; kiadó: fleet `licgen`/`licsend`) | `D` devId (ASCII, **kötelező** — más eszközé eldobva, a floor sem emelkedik), `F` örökös feature-maszk (u32 BE), `Y` éves maszk + lejárat (u32+u32 BE; **csak kijelzés** — az éves kapu a bróker-ACL), `I` kiadás-idő (u32 BE unix), `T` címke (UTF-8, ≤32B), `Q` párosítás-limit (u8; a `CloudPairStart` kapuzza, fw-plafon 8) |

**[4.6] licenc-transzportok:** a célzott `myioc/vendor/<devId>/msg` retained topic (a fw a
4.6-tól erre is feliratkozik) ÉS a `cl_lic` beillesztő-mező — **ugyanaz a blob, ugyanaz a
verify-út**; mindig a nagyobb `seq` győz, a forrástól függetlenül (a beégetett/kézi/topicos
út egyenrangú). Nyugta: retained JSON a `myioc/<devId>/lic/ack`-ra
(`{"v":1,"seq":…,"rc":0,"feat":"0x…","yexp":…,"fw":"…"}`) — a fleet `licstatus` ebből olvas.
**[4.28]** új mező: `"fon":"0x…"` = a ténylegesen **aktív** funkciók (jog és helyi kapcsoló).

**[4.28] Funkció-jogok (feature-kapu).** A licenc `F` (örökös) maszkjának bit-kiosztása —
**végleges**, kihelyezett licencek hordozzák; új funkció mindig a következő szabad bitet kapja:

| Bit | Érték | Funkció | Oldal | Mi áll le, ha nem aktív |
|---|---|---|---|---|
| 0 | `0x01` | MQTT | `/mqtt` | az MQTT-kliens bont, nem csatlakozik |
| 1 | `0x02` | KNX | `/knx` | KNXnet/IP (ETS-) illesztő, GA-tábla szerkesztése/mentése, eszköz-nyilvántartás |
| 2 | `0x04` | DALI | `/dali` | szint-küldés a DALI-panelre, háttér-olvasás, nyilvántartás |
| 3 | `0x08` | DMX | `/dmx` | szint-küldés a DMX-panelre, nyilvántartás |
| 4 | `0x10` | Modbus | `/modbus` | író-push (WR_SET), tábla-szerkesztés/mentés |
| 5 | `0x20` | MIA | `/ai` | a perc-tick (tanulás, előfűtés, fűtés-szünet); az élő termosztát-tartások azonnal feloldódnak |
| 6 | `0x40` | myIO Script | `/prog` | egy program sem fut (ütemezett, kézi, boot) |
| 7 | `0x80` | Inverter Menedzser **[4.42.4]** | `/inv` | a Menedzser áll (olvasás, kézi módok); egy **futó módot még lezár** (az alapot visszaírja az inverterbe), utána nem kérdez és nem ír; `inv.json` → `{"inv":{"v":1,"lic":0,…}}`, az `inv_*` parancsok hibával térnek vissza |

**[4.42.4] Csak kifejezett joggal (fizetős):** az Inverter Menedzser (`0x80`) NEM része a „minden funkció” alapnak
(`FEAT_EXPLICIT`): licenc és beégetett alap nélkül, ill. üres fleet-mezőnél (`cloud.features`) nem él; csak a
fleet adatlapján / a Felhő-kokpitban kipipálva (→ beégetett alap, ill. a licenc `F` maszkja).

Az `Y` (éves) maszk bit 0 = myIO Cloud (`0x01`) — csak kijelzés, a kapu a bróker-ACL.

- **Jog** = a licenc `F` maszkja; licenc **hiányában** a buildbe égetett alap
  (`CFG_FEAT_DEFAULT`, a gyártói konfigból; ha nincs megadva: minden funkció — a licenc
  nélküli eszköz viselkedése nem változik).
- **Helyi kapcsoló** = `cl_feat` (EEPROM 49); csak a jogosult funkciót tudja ki- és
  visszakapcsolni, jogot nem ad.
- **Aktív** = jog ÉS helyben nincs kikapcsolva. Csak az aktív funkció él.
- A nem aktív funkció **menüpontja** eltűnik: a fw minden beállító-oldal `<head>`-jébe
  `var navOff='/mqtt,/prog';` listát tesz (a `setupnav.js` ezt szűri; ha minden aktív, a
  változó nincs). Az **oldala** helyett `303 → /cloud`. A **paraméterei** (`mq_*`, `prog_*`,
  `progen*`, `ai_*`, `dali_*`, `dmx_*`, `mb_*`, `knx*`, `KnxSave`) hatástalanok. A
  **beállításai megmaradnak** (semmi nem törlődik).
- Korlát: a KNX-panel GA-táblája és a Modbus-panel olvasó táblája a **panelen** fut — a
  kapu a beállítást és az M7-oldali írást/illesztőt állítja meg, a betöltött táblát nem törli.
- A `/cloud` oldal JS-változói (verzió-kapu a jelenlétük): `cl_fk` = a fw által ismert
  bitek, `cl_fl` = jog, `cl_fo` = aktív. Soros diag: a `?cloud.` kimenet `feat:` sora
  (`jog / aktiv / alap / helyben-ki`). Eseménynapló: `System,FEAT,local,0x…`.

**[4.7] Üzenet-előzmény (eszköz-oldali üzenet-tár):** az elfogadott `N` tájékoztatók
utolsó 6 példánya a rejtett rendszer-kötet `vmsg.jsn`-jébe kerül (külön fájl — a
cloud.jsn gyári törlése nem vágja el), és a /cloud oldal **Üzenetek** szekciója
mutatja (JS-var: `cl_vh = [[seq,at,sev,'url',{'HU':…}],…]`, verzió-kapu a jelenléte).
A `cl_vnack` **csak olvasott-vízjel** (a szalagot rejti el) — a user az üzenetet nem
törölheti; azonos `seq` újrakiadása a legfrissebb bejegyzést írja felül (nem duplikál).

**[4.7] Eszköz-állapot topic** (`myioc/<devId>/sys`, retained, a fw publikálja
változáskor): kis JSON a gyártói toolingnak (TUI részletlap nem-LAN esete) —
`{"v":1,"bseq":…,"brk":<aktív bróker-index>,"brkn":<lista-hossz>,"keys":…,"kmax":…,
"pw":<párosítás-ablak, perc>,"vnseq":…,"vnack":…,"lseq":…,"lang":"HU","fw":"…"}`.
**[4.28]** új mezők: `"fl"` = funkció-jog, `"fo"` = aktív funkciók (decimális bitmaszk;
licenc nélküli eszközön is kimegy — a `lic/ack` csak kiadott licencnél létezik).
A `lang` a setup **Default Language** (DL, EEPROM 9) nyelvkódja (0=EN, 1=HU, 2=FR,
3=DE — a langinfo.json indexelése): a gyártó ebből tudja, milyen nyelven kell az
ügyféllel kommunikálni — **célzott** vendor-üzenethez elég ez az egy nyelvi változat
(a fleet TUI/DB cache-eli, a vendor_msg.py `--dev` figyelmeztet, ha nem ezen írsz);
a **broadcast** marad többnyelvű (egy topic — vegyes nyelvű flotta). Nincs benne
user-titok (kulcs-darabszám, nem címkék); az aclgen a karanténban is engedi írni.

Fenntartva (a mai firmware **eldobja**): `U` update-available, `R` revoke,
`C` credential-rotate, `M` célzott titkosított üzenet.
**Replay:** típusonkénti `seq`-floor (`cloud.jsn` `vs<i>t`/`vs<i>q`). A politika azonos a
`broker.new`-éval: szigorúan **régebbi** `seq` elutasítva, **azonos** `seq` újra-feldolgozható
(a retained üzenet *kívánt állapot*, nem egyszeri esemény — minden újracsatlakozáskor
megérkezik; változatlan tartalomnál nincs írás és nincs napló-sor).
**Visszavonás:** új `seq` + múltbeli `E` → a szalag aláírt módon tűnik el (üres retained
payloadra a firmware szándékosan **nem** reagál: az nincs aláírva).
**HATÁR — a csatorna soha nem vezérel:** nincs olyan típus, amely parancs-útra vezetne;
ismeretlen típus eldobva. Eszközt kizárólag a fenti per-user aláírt `/cmd` mozgat.

**Jog-leíró** (`perm/<keyId>`, retained — párosításkor, jog-szerkesztéskor,
visszavonáskor és minden kapcsolódáskor frissül; a kulcs törlésekor a topic ürül):
```
{"v":1,"slot":S,"rev":0,"q":{"r":RQ,"f":FQ,"p":PCAQ,"g":GQ},
 "w":{"r":"<hex>","f":"..","p":"..","g":".."},"rd":{ugyanígy, olvasás-jog}}
```
Hex-maszk: a j. hex-karakter (nibble) az `id = 4j+1 … 4j+4` elemeket fedi, a nibble
**bit0 = első id** (LSB-first). A `g` maszk 0-bázisú csoport-index (elem-ID = 501+index),
a csoport-jog a tagokból származtatott. A leíró **megjelenítés-segítő** (az app elrejti,
amihez nincs jog) — a végső szót parancsonként az eszköz `CheckUserPermission`-je mondja ki.

A `cf` mező (**counter-floor**, opcionális) az adott kulcs utolsó **elfogadott** countere.
A kliens ennél nagyobb `counter`-t küldjön. Eszköz-újraindítás után a replay-floor a
persistált plafonra ugrik (utolsó+`CLOUD_CTR_WINDOW`), ezért a boot utáni első `perm`
üzenet ezt a megemelt értéket hordozza — a kliens a `counter`-ét `max(helyi, cf)`-re
szinkronizálja, így a régi párosítások **nem esnek replay-be** újraindítás után. A `cf`
nem titok (aláírás nélkül értéktelen).

**Soros (bench):** `?cloud.` = állapot-dump; `!cloudpair=<slot>.` = párosítás indítása
sorosról (a QR-adatokat a konzolra írja). Konfig-fájl: gyökér `cloud.jsn` (QSPI; az
eszköz-privát kulcs is itt — a fájl az eszközt nem hagyja el).

## 10/D. Flow szabálymotor **[4.4+]**

Kártya-alapú szabálymotor (FLOW_PLAN.md): WHEN (él-vezérelt trigger) / AND
(szint-feltételek) / THEN (akciólánc delay-kártyával). Konfig a QSPI-gyökér
**`flows.jsn`** fájlban (`formatVersion:1`); sapkák: 64 flow / 8 AND / 16 THEN /
32 változó. Az akciók a proxy-rétegen mennek át (védelem/joiner érvényesül).

**Mentés-út:** `PUT /flows.jsn` (fileput, editor-jog) + `flow_reload=1` POST
(info.json) — a motor újraindítás nélkül újratölt.

**HTTP-paraméterek (editor-jog):**

| Paraméter | Hatás |
|---|---|
| `flow_reload=1` | flows.jsn újratöltése (a betöltés a loop-kontextusban fut) |
| `flowen_on=<id>` / `flowen_off=<id>` | flow futásidejű engedélyezés/tiltás (fájlt nem ír; tiltásnál a futó lánc leáll) |
| `flow_fire=<id>` | kézi elsütés: WHEN/AND kihagyva, a THEN-lánc indul |
| `flow_var*<id>=<érték>` | változó azonnali beállítása (a var-triggerek kiértékelődnek; a fájlt nem írja). **[4.10.0 fix]** a kezelő korábban a rossz paraméter-ágban volt (a tokenizáló a `*`-nál megáll, így a csillagos paraméter a `*` ágba jut, a kezelő pedig az `=` ágban ült), 4.10.0 előtt hatástalan |
| `flow_whtest=<slot>` | **[4.4.1]** webhook teszt-elsütés (a BETÖLTÖTT slotot süti el, gap-fék nélkül) |
| `psim_on=<profil>` / `psim_off=<profil>` | **[4.24.0]** jelenlét-szimuláció indítása / leállítása (profil 1..4, a BETÖLTÖTT `sims[]` szerint; leállításkor csak a szimuláció által BE-kapcsolt kimenetek mennek KI; a futó-maszk az EEPROM 48-ba íródik) |

**GET `/flowtrace.json`** *(editor-jog; viewers/pollhz védelem a sysdiag-mintára)* —
élő státusz + trace. `?since=<tseq>` = csak az annál újabb trace-bejegyzések
(inkrementális poll). Mezők: `n/max` (betöltött/max flow), `err`+`errflow`
(parse-hibák), `tickmax/overrun` (büdzsé-statisztika µs-ban), `fired`, `evdrop`,
`vars` (32 érték), `flows`: `[[id, flags, pc, delayHátralékMs, utolsóElsütésMp], …]`
(flags bit0=en, bit1=armed, bit2=fut), `tseq` + `trace`:
`[[koraMs, flowId, ev, kártyaIdx, érték], …]` (ev: 1=elsült, 2=AND bukott,
3=akció, 4=delay indult, 5=kész, 6=esemény elveszett, 7=újra-trigger eldobva,
8=hiba, 9=kézi elsütés, **[4.4.1]** 10=webhook kiment (kártyaIdx=slot, érték=HTTP-kód),
11=webhook hiba (érték: −1=gap/üres slot, −2=sor tele, −3=DNS, −4=connect, −5=timeout,
pozitív=nem-2xx HTTP-kód)). **[4.24.0]** `psim`: `[[profil, fut, maiMód, ablak, BE-maszk,
kézi-maszk, tanultNapok, maRögzített], …]` (csak a betöltött profilok; maiMód 0=véletlen,
1=betanult; ablak 0=nincs/1=esti/2=reggeli; a maszkok a profil `outs[]`-indexei szerint,
tanultNapok bit0=hétfő).

**Soros parancsok:** `?flow.` (státusz-dump: pool, flow-k, büdzsé, hibák),
`!flowfire*<id>.`, `!flowen*<id>*<0|1>.`; **[4.4.1]** `?wh.` (webhook-slotok +
számlálók), `!whfire*<slot>.` (teszt-elsütés); **[4.24.0]** `?psim.` (profilok, futás,
ablak, BE/kézi maszk, tanult napok, mai rögzítés, indító kimenet), `!psim*<profil>*<0|1|2>.`
(leállít/indít/vált).

**flows.jsn kártya-kulcsok** (rövid kulcsok, a szerkesztő írja; kézzel is írható):
`when`: `{"t":"sens","src":"thermo|hum|usens","ch":N|"id":N,"op":"gt|lt","val":x10,"hyst":x10}`
(thermo: `ch` = 1Wire eepromIndex 1..100, érték a ×100 nyersből ×10-re osztva;
hum: `ch` = DHT-csatorna 0..7; `src:"dht"` legacy-ként még elfogadott),
`{"t":"scmp","src":..,"ch":N|"id":N,"op":"gt|lt","src2":..,"ch2":N|"id2":N,"dv":±x10,"hyst":x10}`
(**[4.4]** szenzor-összevetés: A op B+Δ — a forrás-kulcsok a sens-sel azonosak, a B-ág
`src2`/`ch2`/`id2`; `dv` a B-hez adott előjeles Δ ×10; bármelyik oldal STALE → a kártya hamis),
`{"t":"out","id":<egységes ID>,"dir":0|1|2}`, `{"t":"time","min":<perc>,"days":<bitmaszk, bit0=hétfő>}`,
`{"t":"sun","ev":"rise|set","off":±perc,"days":m}`, `{"t":"var","id":1..32,"op":"eq|ne|gt|lt","val":n}`,
`{"t":"boot"}`; `and[]`: sens/scmp(`op`-ban `eq` is, `hyst` = sáv)/out(`"on":0|1`)/`{"t":"twin","from":perc,"to":perc,"days":m}`/var;
`then[]`: `{"t":"rel|grp","id":..,"act":0|1|2}`, `{"t":"pca|fet","id":..,"val":0..255}`,
`{"t":"delay","s":mp}`, `{"t":"var","id":..,"op":"set|inc|dec","val":n}`, `{"t":"log","val":n}`,
`{"t":"msg"}` (navbar-értesítés, M59 üzenetkód),
`{"t":"http","id":<slot 1..8>,"val":n}` (**[4.4.1]** webhook: a `val` a `$val`
helyettesítőbe kerül; a küldés aszinkron, a lánc nem vár rá),
`{"t":"psim","id":<profil 1..4>,"act":0|1|2}` (**[4.24.0]** jelenlét-szimuláció
leállít/indít/vált); `and[]`-ben `{"t":"psim","id":..,"on":0|1}` (fut-e).
**[4.30.0]** Modbus-eszköz (10/E.8): `when` = `{"t":"mbdev","p":<panel-cím>,"a":<slave 1..247, 0 = a panel bármelyik eszköze>,"ev":"lost|back"}`
(az eszköz kiesett / visszajött; trace-érték = a slave-cím); `and[]`-ben `{"t":"mbdev","p","a","on":0|1}` (1 = válaszol – `a`=0-nál a panel
MINDEN figyelt eszköze; 0 = kiesett – `a`=0-nál VAN kiesett; a még nem jelentkezett eszköz egyiket sem teljesíti). A `p` 1..bővítő-szám, az
`ev` csak `when`-ben áll (AND-ban, ill. a `sun`-on a `lost`/`back` hibás kártya), `then`-ben nincs `mbdev`.
Érvénytelen kártya → az adott flow letiltva (S_ERR), a többi fut; hiányzó/rossz
`formatVersion` → az egész fájl elutasítva.

**`hooks[]` — webhook-célok [4.4.1]** (a flows.jsn gyökerében, opcionális; a régi
fw az ismeretlen kulcsot átugorja):

```json
"hooks":[ {"id":1, "name":"ntfy riasztó", "met":1,
           "url":"http://ntfy.lan:8080/myio", "body":"$dev: $msg ($val)",
           "err":1, "gap":3} ]
```

`met`: 0=GET / 1=POST (a body csak POST-nál megy ki, `text/plain`-ként);
`url`: kötelezően `http://` (TLS nincs ezen az úton — tipikusan LAN-os ntfy/hub;
hostname mehet, a feloldás nem-blokkoló DNS-sel, cache-elve); `err:1` = automatikus
elsütés ERROR-szintű naplóbejegyzésnél (globális 60 mp-es fékkel); `gap` =
célonkénti minimum-köz mp-ben (flood-védelem, alap 3). Helyettesítők az URL-ben
és a body-ban: `$dev` (eszköznév), `$flow` (flow-id), `$val`, `$msg`
(`flow`/`errlog`/`test`). A kimenő kérés a Shelly/Link közös slotján, azok
arbiterében fut — a Shelly/Link-pollt nem éhezteti ki; hibára nincs újraküldés
(az eredmény a trace-ben és a `myio_webhook_*_total` metrikákban látszik).

**`sims[]` — jelenlét-szimuláció profilok [4.24.0]** (a flows.jsn gyökerében, opcionális;
a régi fw az ismeretlen kulcsot átugorja):

```json
"sims":[ {"id":1, "name":"Földszint", "mode":0, "outs":[3,7,2001,501],
          "sun":1, "st":-30, "end":1365, "ej":30, "morn":0, "ms":390, "me":465,
          "on1":10, "on2":60, "off1":5, "off2":90, "max":2, "jit":15} ]
```

`mode`: 0=véletlen / 1=betanult (adat nélküli napon véletlen); `outs`: legfeljebb 8
egységes kimenet-ID (relé 1.., FET 101.., csoport 501.., PCA 2001..; érvénytelen ID →
parse-hiba, a többi marad); `sun:1` → az esti kezdet = napnyugta + `st` perc (−180..180),
`sun:0` → `st` = perc-of-day; a kezdet naponta 0–30 perc véletlen késést kap; `end` = a
lefekvés perc-of-day (dél előtti érték = másnap hajnal) ± `ej` perc; `morn:1` → hétköznapi
reggeli ablak `ms`..`me` (±10 perc); `on1..on2` égés, `off1..off2` szünet (perc, 1..240);
`max` = egyszerre égő (1..8); `jit` = a betanult visszajátszás ± eltolása (0..60 perc).
A tanult hét a QSPI-gyökér `psim.bin` fájljában (bináris, `PSM1` fejléc; napváltáskor és
kimenet-lista-változáskor íródik). Rögzítés csak nem futó profilnál, teljes (éjféltől
rögzített), ≥ 2 eseményes napra; a futás közbeni kézi átkapcsolás az adott kimenetet a
leállításig kizárja. Boot után a futó profil folytatódik, és az indító kimenet (az első
`when` = `out` BE-él + `then` = `psim` indítás flow) visszakapcsol (15 s uptime után).

## 10/E. RS485-bővítők + KNX/DALI-átjáró (/expander) **[4.5+]**

RS485-bővítőbuszos (Opta) vezérlőn, és **[4.21]** GIGA-n is, ha a genconfig `expanders[]` ki van töltve (csak átjáró-típusok, címek 1..n):
ott a busz a **Serial1-en (X9 = D0/D1, 3V3 TTL) ↔ az Ext-RS485 panel J13 (AUX) portján** fut (panel-fw 0.6+, második expbus-port + híd a panel
RS-485 busz-portja felé). A vezérlő bootkor ID-próbát küld a Serial1-en: találat → bővítő-mód (a SERIAL_COM SDM630/dps-olvasó és a DewPoint `!pwm`
némul, a Serial1 az M4 expbus-mestere), különben a régi soros mód + 60 s-onkénti újrapróba csendes vonalon. JS-változó: `exp_link` (0 = nincs busz,
1 = RS-485, 2 = Serial1/X9-link). Bővítő nélküli GIGA-n az oldal jelenlét-kapus üzenetet ad. A genconfig `expanders[]` (`type: "io16" | "knx" | "dali"` [4.8.5], `"dmx"` [4.9], `"modbus"` [4.16], `"rs485"` [4.20] = univerzális Ext-RS485: a szerep a panelról) a web-UI
kapuzása (`exp_t[]` 0/1/2, KNX/DALI-maszk); a **tényleges paneltípust a panel mondja meg**
a `0x05 ID` válaszban (`ptype`: 16 Ext16, 17 Ext-KNX, 18 Ext-DALI és 19 Ext-WiSUN
FOGLALT). Az Ext-KNX panel a mester szemével „16 be + 16 ki + 16 szenzor”, a
csatornák KNX-csoportcímekre képződnek (KNX_PLAN.md).

**Ismert panelek nyilvántartása [4.6.2]** — `expseen.jsn` (root):
`{"expseen":{"<cím>":{"t":<ptype>,"fj":<fwMaj>,"fn":<fwMin>,"pv":<proto>,"uid":"<24 hex>","ls":<helyi epoch, 0 = ismeretlen>,"n":<bejelentkezések>}}}`.
Az M4 a relink-ID rekordban (RPC **proto v7**, `MyioExpRelink` 46 B: `ptype, fw_major, fw_minor,
proto_ver, uid[12]` — **M4+M7 PÁROS flash!**) hozza az ID-válasz 20 B-os alapját; az M7 online-átmenetkor
(NEW = új cím, IDENT = típus/fw/UID változott) és LOST-kor (utolsó látás) frissíti, 3 s debounce-szal
menti. A /expander lista = online ∪ ismert címek, cím szerint; soha nem látott cím nem jelenik meg.
evlog: `System,Expander,NEW|IDENT,addr=N,type=,fw=,proto=,uid=` / `FORGET,addr=N`.

| Paraméter | Hatás |
|---|---|
| `exs_del*<cím>=1` | ismert, **OFFLINE** panel elfelejtése (rekord + failsafe-diag törlése; a `expfs.jsn`/`expaux.jsn` beállítások maradnak); online panelre elutasítva |
| `exs_port*<mód>=1` **[4.38]** | a vezérlő SAJÁT RS-485 portjának üzemmódja (MINDEN Optán, a konfigtól függetlenül – JS `exp_rs485cap`; a beépített port címe az első RS485-típusú bővítő-cím, ennek hiányában az első Ext16-típusú, jellemzően 1): `mód` 0 = bővítő-busz, 1 = közvetlen Modbus RTU mester (bővítőpanel nélkül). EEPROM-ba ment (50-es bájt), újraindítás nélkül átáll: az M4 a buszt újraindítja, közvetlen módban a beépített port Modbus-szerepű (ptype 22) panelként jelentkezik be a saját címén (`exp_rs485addr`, UID „OPTA-BUILTIN”), a tábláját a vezérlő őrzi (`mbport.jsn`). JS-változók a /expander lapon: `exp_rs485cap` (1 = a build tudja), `exp_rs485mode` (0/1), `exp_rs485addr`, `exp_builtin` (a beépített port címe, ha most közvetlen módban van, különben 0), `exp_rs485st` (0 nincs adat / 1 fut / 2 átállás / 3 az M4-kép nem ismeri). `info.json`: `"rs485":{"mode":0|1,"addr":n,"st":0..3}`; közvetlen módban **[4.41.4]** a port forgalmi számlálói is (mod 65536): `baud`, `inv` (A/B csere), `tx` (elküldött kérések), `rxb` (vett bájtok), `rxerr` (sérült bájt + túlcsordulás), `rxpar` (ebből paritáshiba), `noise` (eldobott, 4 bájtnál rövidebb zaj-töredék), `skip` (keret, amelyből szemét-bájtot kellett levágni), `stuck` (beragadt adás) – a vonal minősége hálózaton át is mérhető; `modbus.json` panel-objektum: `"bi":1` = ez a beépített port. Soros diag: `?rs485.` Elutasítva: érvénytelen mód / régi M4-kép. |
| `exs_j13*<cím>*<mód>=1` **[4.21]** | az Ext-RS485 panel J13 (AUX) portjának módja (panel-fw 0.6+): `mód` 0 = auto (második mester-port + híd), 1 = ki → CFG TLV `[0x13 J13][1][mód]` + 0x0C SAVE, a panel ~300 ms múlva újraindul. Elutasítva: offline / régi fw (ROLE_CAPS b2 = J13 hiányzik) / ha ez a vezérlő a J13-on át beszél a panellel (`exp_link` 2). Var-blokk: `exs_j13[]` (mód, 255 = nincs), `exs_j13st[]` (állapot: b0 fut, b1 mester-link él, b2 híd-forgalom, b3 az RS-485 porton is mester; 255 = nincs) — a CFG GET 0.6-tól 5 TLV (15 B: ROLE/ROLE_CAPS/ROLE_PENDING/J13/J13_STATE) |
| `exs_role*<cím>*<ptype>=1` **[4.20]** | Ext-RS485 szerepváltás (univerzális panel-fw 0.5+): `ptype` 20 = DMX512-kimenet, 22 = Modbus RTU mester → a panelnek 0x04 CFG TLV `[0x10 ROLE][1][ptype]` + 0x0C SAVE; a panel ~300 ms múlva újraindul és az új típussal jelentkezik be. Előtte CFG GET-tel ellenőrzi, hogy a panel univerzális (3 TLV: ROLE 0x10 / ROLE_CAPS 0x11 = b0 DMX, b1 Modbus / ROLE_PENDING 0x12); régi egyszerepű panelen (1 bájtos ACK) elutasítva. A /expander var-blokkja: `exs_role[]` (a panel szerepe = ptype), `exs_rolecap[]` (0 = nincs váltó), `exs_rolepend[]` |

JS-változók (a cím-1 indexű tömbök): `exs_t[]` (ptype, 0 = soha nem látott), `exs_fj[]`, `exs_fn[]`, `exs_pv[]`,
`exs_n[]`, `exs_uid[]` (24 hex), `exs_ls[]` (helyi epoch), `exs_now` (a vezérlő helyi ideje). Régi fw-n
(nincs `exs_t`) a JS a konfig-listára esik vissza.

**A GA-tábla igazságforrása a PANEL cfgstore-ja** — az oldal a buszon át olvas
(lap-nyitáskor) és ír (mentéskor), a vezérlőn csak RAM-árnyék él. A busz-út:
M7 `ExpRawXfer` → M4 `expRaw`/`expRawRes` RPC → expbus `0x0D KNX` parancs
(alparancsok: GATAB_WR/RD, STATUS, CFG_WR/RD, DIAG_INJ/MON — a drót-formátum
az `expbus_proto.h`-ban). Egyszerre EGY nyers tranzakció fut (egyelemű sor) —
párhuzamos kliens „busy”-t kap, adatvesztés nélkül.

**HTTP-paraméterek (editor-jog):**

| Paraméter | Hatás |
|---|---|
| `knx_sel=<cím>` | KNX-panel kiválasztása (árnyék újratöltése a panelről) |
| `knx_ga<sor>=fő/közép/al` | csoportcím a sorban (üres = sor törlése); csak az árnyékot írja |
| `knx_dir<sor>=0..3` | irány: 0=nincs, 1=bemenet, 2=kimenet, 3=szenzor |
| `knx_dpt<sor>=0..3` | DPT: 1=1.x (bool), 2=5.001 (0..255), 3=9.x (float16) |
| `knx_loc<sor>=0..15` | csatorna a panelen belül |
| `knx_tgt<sor>=0..SENQ` | cél-usensor-slot (csak szenzor-sor; mentéskor auto-enable) |
| `knx_inv<sor>` / `knx_ir<sor>` | invert / init-read flag billentése |
| `KnxSave` | a TELJES árnyék kiírása a panelre (12×GATAB_WR + 0x0C SAVE commit) |

A szenzor-út: panel `SENS`-válasz (`{id, target, rev, val10, flags}` rekordok)
→ M4 rev-szűrés → `getSens` RPC (1 Hz) → `SenSetValue(target, val10)` — a
KNX-szenzor a termosztát/napló/riasztás szemével azonos bármely uSensorral.
Bemenet-út: KNX-taszter → esemény-FIFO → gombesemény az
`abs = 8 + (cím−1)·16 + csatorna` sorszámon. Kimenet-út: PCA-parancs →
változás-összevonás + throttle (default 500 ms/csatorna) → GroupValueWrite.

**Korlát:** KNX Data Secure-ös csoportcímeket a panel nem kezel (a manual
20/C fejezete részletezi); a bővítő-online állapot a `?m4.` diagban és a
getIn-snapshot `expOnline` bitmapjében is látszik.

### 10/E.1 Ext16 1Wire-hőmérők + AUX2/3 **[4.5.10+]**

**1Wire-út:** panel (AUX1, USART3 single-wire, nem-blokkoló motor) → stabil slot-tábla
(0..15; új ROM az első szabad slotba, hiányzó ROM 3 keresés után szabadul) → `0x0B SENS`
al-kérések: `[0x00]` értékek (közös rekord `id=slot, target=0` + záró `gen` bájt; a `rev`
változásra ÉS életjelként 60 s-enként lép, mert a mester csak rev-váltást továbbít és a
hőmérő-slot 255 s-os elavulás-őre különben billentene),
`[0x01]` ROM-lista (`[n][gen][n×{slot, rom[8], flags}]`), `[0x02]` rescan → M4 tükör
(`getRoms(cím)` RPC: `[cím][gen][n][n×{slot,rom8}]`; `getSens` bejegyzés `gen` mezővel,
proto v5) → M7 `_OneWireBus.ino`: ROM → **EEPROMID** (a meglévő EEPROM 100..892 ROM-tábla,
`CheckAddress`, `sensors.bak`) → **klasszikus hőmérő-slot** `SetTempByEepromID(busz,
EEPROMID, tized×10)` (busz = (ID−1) mod 4) — így a szenzor a `sensor.json`/`sens_out.json`
„sensors” blokkjában (`{"id":ID,"temp":×100}` → app), a Bemenetek-oldal nevei
(`t_descr*<ID>`), a `t_log_<ID>` CSV, az aktivátor 1..100, a Flow 1200+ID, az MQTT
`temp/<ID>` és a Link szemével azonos a GIGA saját 1Wire-hőmérőivel. uSensor NEM vesz részt.

**AUX2/3:** 0–10 V módban a panel az **AUX2-re a saját Ki15 (PCA abs-idx (cím−1)·16+14),
az AUX3-ra a Ki16** PCA-értékét tükrözi (auxmotor `pca_write`-wrapper; 0..255 = 0..9,9 V) —
a csatorna a Kimenetek oldalon konfigurált közönséges dimmer (PWM, fade, időzítő, Flow,
keverő-termosztát), külön AUX-érték nincs. `expaux.jsn` (root): `{"expaux":{"<cím>":{"m0","m1"}}}`
(mód: 0 = 0–10 V, 1 = ledszalag [elfogadva, effekt később]); mód-váltás → `setAux` RPC
(`MyioAuxCmd`, value=0 = figyelmen kívül) → M4 expsched → `0x09 AUX SET`, online-átmenetkor
újraküldve; a panel cfgstore-jába `0x0C SAVE`. JS: `exa_m[]` (index `(cím−1)·2+pin`), `exa_pv[]`
(a tükrözött PCA aktuális értéke); a Kimenetek/PCA oldalon `expQ`/`expKnx` globálok → `AUX2/AUX3` jelvény.

**HTTP-paraméterek (editor-jog):**

| Paraméter | Hatás |
|---|---|
| `ow_rescan*1=1` | azonnali ROM-keresés minden online Ext16-panelen |
| `ow_scan=1` | **[4.27]** ugyanez, és a vezérlő saját 1-Wire buszai is (ld. 4.2) |
| `ow_del*<EEPROMID>=1` | nem jelenlévő szenzor regisztrációjának törlése (a slot ROM-ja nullázva, a hőmérő-slot felszabadul, az ID-k nem csúsznak) |
| `t_descr*<EEPROMID>=<név>` | a meglévő Bemenetek-oldali név-kulcs (változatlan) |

(A `*`-os kulcsok a kérésfeldolgozó csillagos ágán futnak — `ExpSettingsParamStar` —, a `knx_*`
kulcsok az `=`-ágon; mind az `info.json`-ra POST-olt `név=érték` törzsben.)
| `SensorBackup` / `SensorRestore` | a meglévő admin-parancsok: EEPROM ROM-tábla ↔ `sensors.bak` |
| `exa_m*<cím>*<pin>=<0\|1>` | AUX-mód (pin 0 = AUX2, 1 = AUX3) + panel-commit; az érték a Ki15/Ki16 PCA-csatornáé (`PCA*<id>`) |

JS-változók a /expander oldalon: `ow_q, ow_rom[], ow_seen[] (cím<<4|slot, −1 = nincs jelen),
ow_val[] (tized °C), ow_age[] (s, 65000 = soha), ow_rx`;
`exa_m[], exa_pv[]` (index `(cím−1)·2+pin`).
Diag: `?m4.` → `sensRx` (target≥1) + `owRx` (1Wire). Bench: `tools/exp_flash.py sim --ow N`,
`sens`, `aux get|set`.

### 10/E.2 Ext-DALI átjáró – nyilvántartás-modell (/dali, dali.json) **[4.8.6+]**

Genconfig: `expanders[].type: "dali"` → `MYIO_EXPT_DALI 2` + `MYIO_EXP_DALI_MASK` + `MYIO_DALI_EP_MAX`
(81 × DALI-panel); `MYIO_EXP_GW_MASK = KNX|DALI` = gateway-panelek (nincs AUX2/3, 1Wire,
failsafe-program, ROM-lista). Terv: `DALI_PLAN.md` 9.; panel-fw 0.3 (`MyIO_Exp16/app/src/dali/`).

**Modell:** végpont (ep) = `0..63` rövidcím, `64..79` csoport, `80` broadcast egy panelen; a végpont egy
PCA-csatornához csatolható (`pca` 1..PCAQ, 0 = nincs), ami NEM Ext16/KNX raszter (a DALI-panel saját
16-os blokkja + az SQ fölötti virtuális csatornák). Nyilvántartás: `dali.jsn` (root):
`{"dali":{"v":1,"pool":[lo,hi],"ep":[{"p","e","pca","fd","fr","po","sf","mn","mx","cv","g","dt","pm","f"}…]}}`
(fd fade-kód, fr fade-ráta, po power-on, sf system failure, mn/mx, cv görbe, g csoport-bitmap, dt/pm olvasott,
f: b0 létezik, b1 param-olvasás érvényes). Csatoláskor a csatorna `PCA_PWM` be.

**Szint-út:** PCA-frissítés (`PCAUpdate` → `DaliOnPcaRefresh`, rövidcím: csak változásra, dedupe az M7-en) /
`ChangePCA` → `DaliOnPcaCommand` (csoport, broadcast: MINDIG kimegy + a tag-lámpák PCA-memóriáját tükrözi,
tagság = `g`) → `IoBusSetDali` → **`setDali` RPC** (`MyioDaliCmd`, max 48 × {addr, ep, val}, proto v10,
M4+M7 páros) → M4 expsched DALI-fokozat (panelenként `dali_val[81]`, online-átmenetkor az ismert
rövidcím-szintek újra) → `0x0E LEVELS [n][n×{ep,val}]` → panel round-robin DAPC (255 → 254).

**Param-út (nem-blokkoló, `DaliTick`):** `PARAM_WR [ep][pid][val]` (pid 1 fade time, 2 fade rate, 3 power-on,
4 system failure, 5 min, 6 max, 7 görbe (DT6), 8/9 csoport add/del, 10 rövidcím-csere, 11 reset, 12 identify) →
a panelen DTR0 + STORE ×2; `PARAM_RD [ep]` → query-sor (status, actual, fade, power-on, sys-fail, min, max,
phys-min, groups, DT, version, DT6-görbe) → `PARAM_RES` 20 B. **Egészség-poll** (cfg[4] poll_mode 0/1/2,
cfg[5] periódus s): QUERY STATUS az ismert rövidcímeken → lámpahiba-bitmap (STATUS [24..31]), power-cycle bit
→ az ismert szint újraküldése (STATUS [32..33] számláló), nem válaszoló bitmap [40..47] (panel fw 0.4: **2-strike**,
két egymás utáni kimaradt válasz); mód 2: + ACTUAL LEVEL (`LEVELS_RD [start][count]`). STATUS 48 B. Failsafe (cfg[1]=1):
mester-vesztéskor broadcast OFF.

**ACTUAL-átvétel [4.8.7, panel fw 0.4]:** a panel az ACTUAL-t minden szint-parancsnál (LEVELS, power-cycle-visszaállítás,
IDENTIFY, failsafe; csoport/bcast: minden cím) 0xFF-re érvényteleníti, és csak a következő lekérdezés ad friss értéket
(a lekérdezés alatt érkező szint a választ eldobja); STATUS [38..39] = lezárt poll-körök (u16). Az M7 háttér-olvasója
(`DaliBgTick`, a param-munkasor üres állapotában, `DALI_BG_PERIOD_MS` 5 s): panelenként STATUS (absent/lámpahiba/kör-számláló a
RAM-ban), és ha poll_mode 2 + új kör → `LEVELS_RD` a csatolt rövidcímek tartományára (≤ 32/keret, 2 keret 32 fölött) →
`DaliAdopt`: friss (≠ 0xFF), nem absent, nem fade-elő (STATUS b4) lámpán, a saját küldés után `DALI_ADOPT_GUARD_MS` (3 s)
letelte után, ha a driver szintje ≠ a csatorna értéke a driver MIN/MAX-ára vágva (255 → 254) → `PCA[] + PCA_refresh`
(`_daliLast` = az új érték, így a refresh-hurok nem küld vissza DAPC-t). Számláló: dali.json `adopt`. **Panel-gotcha (fw 0.4):**
a 0-s rövidcím + szint 0 = csupa-nulla DALI-keret (0x0000), amit egyes driverek (SMT-024-200VMH) eldobnak → a panel ilyenkor
OFF parancsot (0x0100, azonnali) küld; echo-hibás szint-keretet egyszer újraküld.
**Panel-újraindulás:** a panel a POLL-státuszban `EXPBUS_ST_DALI_UNSYNC` (0x0040) bitet ad az első LEVELS-ig; az M4
erre az ismert rövidcím-szinteket újraküldi (gyors reboot, offline-átmenet nélkül is); az M7 a relink-generáció
változására szintén újraküld (M4-újraindítás után üres M4-kép ellen).

**dali.json:** `{"dali":{"epq","n","pcaq","sq","expq","expt":[0/1/2…],"pool":[lo,hi],"poolset","busy","adopt","msg",
"panels":[{"a","on","st":[48],"comm":[18],"cfg":[8]}],"ep":[{"i","p","e","pca","pv","pwm","fd","fr","po","sf",
"mn","mx","cv","g","gr","dt","pm","f","r":[fd,fr,po,sf,mn,mx,cv],"ls","act"}]}}` (pca/pool 1-alapú abs csatorna, P-id = 2000+; `gr` = a driverből
olvasott tagság, `r` = a driverből olvasott paraméterek (255 = nincs), `ls` = utoljára küldött szint, `act` [4.8.7] = a driver
friss szintje a háttér-pollból (255 = nincs), `adopt` [4.8.7] = átvett szintek száma boot óta). **dali.jsn [4.8.7]:** az ep-rekord
`"gr"` és `"r":[7]` mezővel is perzisztál (a driverből olvasott értékek újraindítás után is látszanak).

**HTTP-paraméterek (editor-jog, `info.json`-ra POST):**

| Paraméter | Hatás |
|---|---|
| `dali_scan*<panel>=1` / `dali_comm*<panel>*<mód>*<kezdő>=1` / `dali_abort*<panel>=1` | scan / felcímzés (mód 0 = mind, 1 = csak címtelen) / megszakítás |
| `dali_add*<panel>*<ep>=1` / `dali_addall*<panel>=1` / `dali_del*<i>=1` | végpont felvétele (rövidcím: PARAM_RD automatikusan) / az utolsó scan minden új címe / törlés |
| `dali_pca<i>=<P-id\|abs\|0>` | csatolás (csak megengedett, szabad csatorna; 0 = leválasztás) |
| `dali_fd/fr/po/sf/mn/mx/cv<i>=<érték>` | kívánt paraméter a nyilvántartásban |
| `dali_gt*<i>*<g>=1` | csoport-tagság billentése (kívánt) |
| `dali_rd*<i>=1` / `dali_wr*<i>=1` / `dali_ident*<i>=1` / `dali_reset*<i>=1` / `dali_sa*<i>*<új>=1` | olvasás / kiírás (fade, power-on, sys-fail, min/max ha olvasva, görbe, csoport-diff, majd újraolvasás; **csoport/broadcast végponton** egy csoport-/broadcast-címzésű parancssor minden tagba + a tagok kívánt értékei átveszik + tag-RD) / azonosítás / reset / rövidcím-csere |
| `dali_plo=<P-id>` / `dali_phi=<P-id>` / `dali_auto*1=1` | pool tól/ig / kiosztás a poolból |
| `dali_cfg*<panel>*<mező>=<érték>` | panel-cfg (0 PSU aktív-LOW, 1 buszáp tiltva, 2 failsafe, 3 hiccup s, 4 adó-komp µs, 5 poll-mód, 6 poll-periódus s) → CFG_WR + SAVE |
| `PCA*<P-id>=<0..255>` | a szokásos kimenet-út (teszt-csúszka) |

A /expander lapon a DALI-kártya csak státusz-kivonatot kap (`dali_pn/pst/pep[]`). Bench: `tools/exp_flash.py
dali levels|param|status`, `MyIO_Exp16/tests/test_dali.c` (1112 assert).

### 10/E.3 Ext-DMX átjáró – lámpatest-nyilvántartás (/dmx, dmx.json) **[4.9.0+]**

Genconfig: `expanders[].type: "dmx"` → `MYIO_EXPT_DMX 3` + `MYIO_EXP_DMX_MASK` + `MYIO_DMX_PANEL_N` +
`MYIO_DMX_FX_MAX` (64 × DMX-panel); `MYIO_EXP_GW_MASK = KNX|DALI|DMX`. Terv: `DMX_PLAN.md`; panel-fw
`expdmx` 0.1 (`MyIO_Exp16/app/src/dmx/`), expbus `0x0F` (STATUS/CFG_RD/CFG_WR/LEVELS/LEVELS_RD/FILL),
POLL-státusz `EXPBUS_ST_DMX_UNSYNC 0x0080`. RPC: `setDmx` (`MyioDmxCmd`, 48 × {addr, slot u16, val}),
proto **v11** (M4+M7 páros flash).

**Modell:** lámpatest (fx) = panel `p` + DMX-kezdőcím `a` (1..512) + típus `t` (0 dimmer 1 ch, 1 RGB 3 ch,
2 RGBW 4 ch, 3 általános `n` ≤ 16) + csatornánként PCA-csatolás `c[k]` (1..PCAQ, 0 = nincs); a k. csatorna
slotja = `a + k`. Csatolható: nem Ext16/KNX/DALI raszter (a DMX-panel saját 16-os blokkja + az SQ fölötti
virtuális csatornák), nem DALI-csatolt. Nyilvántartás: `dmx.jsn` (root):
`{"dmx":{"v":1,"pool":[lo,hi],"fx":[{"p","a","t","n","c":[…],"f"}…]}}`. Csatoláskor `PCA_PWM` be.

**Szint-út:** `PCAUpdate` → `DmxOnPcaRefresh` (csak változásra, dedupe az M7-en) → `IoBusSetDmx` →
`setDmx` RPC → M4 `expsched` DMX-fokozat (1b, `dmx_val[512]` + dirty/set bitmap) → `0x0F LEVELS`
(≤ 64 hármas/keret) → a panel univerzuma (folyamatos adás, period_ms, default 25 ms). Online-átmenet / UNSYNC
→ a valaha beállított slotok újra. Nincs csoport/broadcast szemantika (a DMX egyirányú).

**`dmx.json`:** `{"dmx":{"fxq","n","pcaq","sq","expq","expt":[0/1/2/3…],"pool":[lo,hi],"poolset","test":i,
"dbound":[DALI-csatolt virtuális csatornák],"msg","panels":[{"a","on","nfx","st":[32 B STATUS],"cfg":[8 B]}],
"fx":[{"i","p","a","t","n","c":[…],"pv":[…],"pwm":[…],"ls":[…]}]}}`. STATUS: `[1]` flagek (b0 TX_RUN, b1 DIRTY,
b2 FS_FIRED, b3 MASTER_LOST, b4 UNSYNC), `[2..3]` nslots, `[4..7]` keretek, `[8..9]` HAL-hiba, `[10..11]` késett
ütem, `[12..13]` ismert slot, `[14]` fs_state, `[15]` adó foglalt, `[16..19]` uptime s, `[20..23]` utolsó LEVELS
óta ms (0xFFFFFFFF = nincs), `[24]` period_ms, `[25]` mab_us, `[26..27]` break_us. CFG: `[0..1]` nslots,
`[2..3]` break_us, `[4]` mab_us, `[5]` fs_mode, `[6]` flags (b0 DE aktív-alacsony), `[7]` period_ms.

**POST-paraméterek** (EDITOR, `_ExpSettings.ino` → `_Dmx.ino`):

| Paraméter | Hatás |
|---|---|
| `dmx_add*<panel>*<kezdőcím>*<típus>=1` | lámpatest felvétele |
| `dmx_del*<i>=1` | törlés a nyilvántartásból |
| `dmx_test*<i>=1` | minden csatorna 255 1,5 s-ig, majd vissza a PCA-értékre |
| `dmx_bo*<panel>=1` | blackout: FILL 1..512 = 0 + a csatolt csatornák PCA-ja 0 |
| `dmx_auto*1=1` | a pool szabad csatornáinak kiosztása a csatolatlan lámpatest-csatornákra |
| `dmx_cfg*<panel>*<mező>=<érték>` | panel-cfg (0 nslots, 1 break_us, 2 mab_us, 3 fs_mode, 4 DE aktív-alacsony, 5 period_ms) → CFG_WR + SAVE |
| `dmx_c<i>_<k>=<P-id\|abs\|0>` | a k. csatorna csatolása |
| `dmx_a<i>=<kezdőcím>` / `dmx_t<i>=<típus>` / `dmx_n<i>=<n>` | kezdőcím / típus / csatornaszám (csak általános) |
| `dmx_plo=<P-id>` / `dmx_phi=<P-id>` | pool tól / ig |
| `PCA*<P-id>=<0..255>` | a szokásos kimenet-út (csúszka) |

A /expander lapon a DMX-kártya státusz-kivonatot kap (`dmx_pn/pst/pfx[]`). Bench: `tools/exp_flash.py dmx
status|levels|fill|rd|cfg`, `MyIO_Exp16/tests/test_dmx.c` (767 assert), `test_sched.c` DMX-fokozat.

### 10/E.4 KNXnet/IP ETS-illesztő (tunneling-szerver) **[4.14+]**

Az Ext-KNX panellel szerelt vezérlő **KNXnet/IP tunneling-szerver** (UDP 3671, felderítés
multicast 224.0.23.12): az ETS6 vagy bármely KNXnet/IP-kliens (knxd, Calimero, Home Assistant)
tunnelt nyit rá, és a panel TP1-buszán ad/vesz táviratokat. Nem HTTP-végpont – a webes
felület csak a kapcsolót és a státuszt adja.

- **Kapcsoló/perzisztencia:** `/expander` (4.15-től `/knx`) POST `knxip_en=<bármi>` (toggle) → `knxip.jsn` `{"en":0|1}`;
  `knxip_drop=1` = az élő tunnel bontása. A `/expander` JS-változói: `knxip_en`, `knxip_st`
  (0 ki / 1 hallgat / 2 ETS kapcsolódva), `knxip_ia` (tunnel-IA = a panel saját IA-ja, u16),
  `knxip_bus` (KNX-busz él), `knxip_cli` ("a.b.c.d"), `knxip_cnt=[connects, disconnects, req, con,
  ind, ack_to, bus_to, q_drop, bad_pkt, inject_err]`, `knxip_err` (utolsó KNXnet/IP-hibakód).
- **Protokoll-készlet (v1):** SEARCH_REQUEST(+EXTENDED), DESCRIPTION, CONNECT (CRI 04/02 =
  tunnel, link-layer; más típus → E_CONNECTION_TYPE 0x22, foglalt → E_NO_MORE_CONNECTIONS 0x24),
  CONNECTIONSTATE (120 s heartbeat-időtúllépés), DISCONNECT, TUNNELLING_REQUEST/ACK (cEMI
  L_Data.req → busz; L_Data.con + L_Data.ind vissza; 1 s ACK-várás, 1 ismétlés, majd bontás),
  TUNNELLING_FEATURE_GET (max APDU 15, IA, busz-állapot). Nincs device-management kapcsolat,
  routing, KNX IP Secure; extended keret → negatív con.
- **Út a buszra:** `0x0D` KNX-parancs `0x12 DIAG_XFER` alparancsa (injekt + monitor-ring egy
  busz-fordulóban; `expRaw` RPC, nem blokkoló), tunnel alatt 40 ms-os pollal; a panel (expknx ≥ 0.2)
  a saját IA-jára és broadcastra is nyugtáz.
- **Socket-keret (Opta, lwIP `MBED_CONF_LWIP_SOCKET_MAX` = 4):** a HTTP-figyelő + Cloud +
  webkliens + kimenő kérések a 4 netsocket-slotot folyamatosan kitöltik, ezért a 3671-es UDP
  NEM `EthernetUDP`, hanem **nyers lwIP `udp_pcb`** (`MyIO_M7/knxip_udp_raw.cpp`: udp_new/bind/
  recv/sendto + IGMP-csatlakozás a tcpip-szálban, `tcpip_callback`; ring-pufferek a loop felé) —
  nem fogyaszt slotot, bootkor azonnal nyílik. Soros napló: `KNXIP: ETS-illeszto BE (UDP 3671
  nyers lwIP pcb, …)`. A NetIf `udpBegin` bukott `begin()` után `stop()`-pal takarít és
  `[ERROR] udpBegin: nincs szabad LWIP-socket`-et naplóz (ez a többi UDP-fogyasztót érinti).
- **genconfig:** `config.knx = {"ip": true, "tunnels": 1, "knxq": 16}` → `MYIO_KNXIP` (a modul csak
  ezzel fordul be), `MYIO_KNX_TUNNELS`, `MYIO_KNXQ`; csak M7-et érint.
- **KNX-eszköz-nyilvántartás + címzés ETS nélkül (`_KnxDev.ino`, `knxdev.jsn`
  `{"knxdev":[{"ia":4353,"m":1968,"n":"név"}]}`, max `MYIO_KNXQ`):** `/expander` POST
  `knxdev_scan=1` (prog-módú eszközök: A_IndividualAddress_Read broadcast, 1,5 s gyűjtés),
  `knxdev_prog=a.l.d` (cím beírása: szabad-e → pontosan 1 prog-módú → A_IndividualAddress_Write →
  visszaolvasás → lista + DeviceDescriptorRead), `knxdev_add=a.l.d`, csillagos: `knxdev_ping*<i>=1`
  (T_Connect-ACK), `knxdev_info*<i>=1` (maszk), `knxdev_del*<i>=1`, `knxdev_n*<i>=<név>`.
  Aszinkron (1 keret egyszerre, a tunnel mellett); JS-változók: `knxdev_q`, `knxdev_busy`,
  `knxdev_rc` (1 scan ok, 2 cím beírva, 3 típus, 4 jelen, 5 nem válaszol, 6 nincs válasz, 10 foglalt
  cím, 11 nincs prog-módú, 12 több prog-módú, 13 ellenőrzés bukott, 14 buszhiba, 15 tele, 16 foglalt,
  17 rossz cím, 18 már listázva), `knxdev_rcia`, `knxdev_prog[]` (utolsó találatok), `knxdev_ia[]`,
  `knxdev_m[]`, `knxdev_age[]` (s, −1 = még nem), `knxdev_nm[]`.
- **Bench:** `tools/knxip_bench.py --host <ip> {search|describe|monitor|devinfo|progread|send|feature}`
  (ETS-szerű kliens); a mag host-tesztje `MyIO_Exp16/tests/test_knxip.c` + `knxip_sim.c`.

### 10/E.5 KNX oldal – entitások, nevek, csatolás (/knx) **[4.15+]**

A KNX-rész (GA-tábla, KNXnet/IP ETS-illesztő, eszköz-nyilvántartás) a `/expander` lapról külön
**`/knx`** oldalra került (Link → KNX, `js/knx.js`); a `/expander` KNX-kártyáján csak státusz-kivonat
(`knx_off`, `knx_stat`) és link maradt. A lap JS-var-blokkját `KnxPageVars()` adja (`_ExpSettings.ino`):
`exp_q/exp_on/exp_t[]`, `knx_addr`, `knx_senq`, `knx_pcaq`, `knx_sq`, `knx_usmin` (Optán 9: az uszenzor
1–8 az I1–I8), `knx_dirty`, a 10/E.4 `knxip_*` és `knxdev_*` változói, `knx_off`/`knx_stat[24]`, a tábla
`knx_ga/dir/dpt/loc/fl/tgt[48]`, **`knx_nm[48]`** (sor-nevek) és a csatolás-legördülők nevei
(`PCA_description[]`, `switch_description[]`, `usens_description[]`).

**KNX-entitás = egy GA-sor:** név + csoportcím + irány + DPT + myIO-elem. A myIO-elem a panel
rasztere szerint: kimenet-sor → PCA `(cím−1)·16 + loc + 1` (P-id 2000+; pl. #3 loc 0 = P2033),
bemenet-sor → bemenet `(cím−1)·16 + loc + 1` (pl. #3 loc 0 = 33-as bemenet), szenzor-sor → uszenzor
`tgt` (Optán ≥ 9). A legördülő a `knx_loc<sor>` / `knx_tgt<sor>` paramétert küldi (10/E). A tábla
igazságforrása a PANEL (`KnxSave`); a nevek a vezérlőn: **`knx.jsn`** (root)
`{"knx":{"v":1,"n":["név0",…48]}}`, slot szerint.

| Paraméter | Hatás |
|---|---|
| `knx_n<sor>=<név>` | a sor neve (max 20 karakter) → `knx.jsn` azonnal mentve |
| a 10/E `knx_*` paraméterei + `KnxSave` | változatlanok (a /knx lapról is ugyanazok mennek) |
| `knxip_*`, `knxdev_*` (10/E.4) | változatlanok, a /knx lapról |

Eszköz-oldali összekötés (GA ↔ KNX-objektum) ETS nélkül: `tools/knx_dl.py` (System B letöltő, KNX_PLAN 10.8).

## 10/F. Riasztóközpont — SIA DC-09 vevő (/alarm) **[4.5.8+]**

A vezérlő a riasztóközpont **távfelügyeleti IP-vevőjének** (ARC/CMS) szerepét tölti be:
a központ ANSI/SIA DC-09 kereteket küld TCP-n és/vagy UDP-n a beállított portra (alap
7080, **csak LAN**), a vezérlő nyugtáz és az eseményekből partíció-állapotot vezet.
Csak a GIGA/Opta (4.5.8+) firmware tudja; a Due nem. Terv/napló: `ALARM_PLAN.md`,
protokoll-réteg: `MyIO_M7/sia_proto.h` (host-tesztelt, `bench_sia/`).

**Keret (titkosítatlan):**
```
<LF> CCCC 0LLL "SIA-DCS" ssss [Rr] Ll #acct [#acct|Nri1/BA01/id5] [_HH:MM:SS,MM-DD-YYYY] <CR>
```
`CCCC` = CRC-16/ARC (poly 0xA001 reflektált, init 0; `"123456789"` → `BB3D`) az első `"`-től
a `<CR>` előtti utolsó karakterig; `0LLL` = ugyanennek a szakasznak a hossza hexában.
Token: `"SIA-DCS"` (DC-03 kódok), `"ADM-CID"` (Contact ID: `[#acct|QEEE GG ZZZ]`, Q=1 új /
3 visszaállás / 6 korábbi; a kód a DC-03-ra képződik, pl. 1130→BA, 3401→CL, 3441→NL,
1301→AT), `"NULL"` (életjel). `"*…"` (titkosított) → **DUH** válasz, nincs feldolgozás.
Válasz: `"ACK"` (a keret sorszáma/R/L/fiókja tükrözve, `[]`, opcionális GMT-időbélyeg),
`"NAK"0000R0L0[]` (CRC/hossz/keret-hiba vagy idegen fiók), `"DUH"` (titkosított).

**Esemény-osztályok (SIA-kód → hatás):** riasztás (BA BV BM FA FV GA HA PA MA QA TA WA ZA
KA SA UA EA) → partíció **3 = RIASZTÁS** + napló `E` + M64; éles (CL CA CF CP CQ CS CW CJ CK
CE CT) → **2**; részleges (NL CG) → **1**; hatástalan (OP OA OQ OS OK OJ OG OR) és törlés
(BC OC) → **0**; hiba be/vissza (AT/AR tápláz, YT XT YM / YR XR YN akku, YC YS LT / YK LR
komm., TA TT / TR szabotázs, BT FT GT HT UT ZT KT WT MT ET XE / BJ FJ GJ HJ UJ ZJ KJ WJ MJ
ER zóna) → hiba-bitmaszk; teszt (RP RX RA RY) és NULL → csak számláló; bypass (BB FB UB HB
GB / BU FU UU HU GU) → napló `I`. Partíció = `ri<n>` (hiányzó/0 → 1; ALARM_PARTQ [alap 4,
max 8, genconfig-define] felett csak napló).

**Univerzális szenzor-kötés:** `al_s<p>=<id>` — a szenzor értéke `állapot×10`
(0/10/20/30). A Flow `sens` kártyája, a relé/PCA-aktivátor (300+id), az MQTT usens-publish
és az app ezt látja. Kötéskor `sen_Enabled=1`, `sen_Refresh=0` (failsafe ki); a vezérlő 60 s-
onként újraküldi az értéket (csak már látott partícióra).

**HTTP-paraméterek (editor-jog, toggle-szemantika, `AlarmSave=1` perzisztál):** ld. 4.2.
**`GET /alarm.json`** (editor-jog):
```json
{"alarm":{"en":1,"tcp":1,"udp":0,"rx":12,"ack":11,"nak":1,"duh":0,"crc":1,"rej":0,"perr":0,
 "ev":9,"sim":0,"tr":0,"age":42,"ip":"192.168.1.60","raw":"5AC10036SIA-DCS0007L0#1234[...]",
 "p":[{"st":2,"c":"CL","z":0,"u":3,"age":42,"sen":2},{"st":0,"c":"","z":0,"u":0,"age":-1,"sen":0}]}}
```
`tcp/udp` = ÉLŐ figyelő/bind; `age` = mp az utolsó érvényes keret óta (−1 = még nem volt);
`tr` bitek: 1 AC, 2 akku, 4 szabotázs, 8 kommunikáció, 16 zóna/bővítő, 32 felügyelet-vesztés
(saját); `p[]` partíciónként: `st` 0..3, `c` utolsó kód, `z` zóna, `u` user, `sen` kötött
usens. A `/alarm` oldal ugyanezt `al_live`-ként kapja + `al_en/al_port/al_tcp/al_udp/
al_acct/al_sup/al_ats/al_partq/al_dirty/al_rst/al_senq`. A `/network` oldal `nsvc_sia`
(élő socket-szám 0..2) + `nsvc_siaport`.

**Konfig-fájl** `alarm.jsn` (QSPI gyökér): `{"alarm":{"en":1,"port":7080,"tcp":1,"udp":0,
"acct":"1234","sup":5,"ats":1,"s1":2,"s2":0,"s3":0,"s4":0}}`.

**Napló-sorok:** `System,Alarm,<fiók>,<kód>[(CID<n>)],ri=<p>,z=<zóna>[,u=<user>][,<megjegyzés>]`
(`E` szint riasztásnál → az `err:1` webhook-slotok is elsülnek; `I` egyébként),
`System,Alarm,supervision-lost` / `supervision-ok`, `<user>,AlarmSave,<en>,<port>`.
Navbar: **M64** riasztás, **M65** felügyelet-vesztés.

**Soros:** `?alarm.` (állapot-dump), `!siasim*Nri1/BA01.` (szimuláció DC-03 adatblokkal).

**Socket-költség / korlátok:** TCP-listener 1 W5500-socket (listenDepth 1), UDP-bind 1; a
TCP-regisztráció csak boot-kor (`Net.begin` előtt) → en/port/tcp-változás **újraindítást**
kér (`al_rst`), az UDP futásidőben nyit/zár. Port 1024..49151 (49152 felett a SockReap
kimenőnek nézné a bejövő klienst). Nincs titkosítás (AES), nincs vezérlés-irány
(élesítés/hatástalanítás) — arra a hardveres út (PGM + kulcsos zóna, manual 20/D A) marad;
a vezérlés-protokollok (Satel INTEGRA, Jablotron JA-121T, Hikvision ISAPI) FUTURE_IDEAS 16.
Teszt-eszköz: `sia_bench.py --host <ip> 'Nri1/BA01'` (TCP/UDP, `--cid`, `--null`, `--badcrc`,
`--enc`, `--loop`).

## 10/G. myIO Script – myIO Script **[4.10+]**

PLC-szerű kis szöveges nyelv (PROG_PLAN.md; mag: `MyIO_M7/prog_lang.h/.cpp` — Arduino-független,
host-teszt `bench_prog/`; héj: `MyIO_M7/_Prog.ino` + `prog_defs.h`). Programonként egy fájl:
**`prog/N.txt`** (QSPI-gyökér, N = 1..16 GIGA / 1..8 Opta), amely betöltéskor bytekódra fordul, és a
loop `ProgTick()`-je (PhaseMark 28, a FlowTick után) **ciklikusan** futtatja: minden ciklusban az
elejétől a végéig (PLC-scan), az állapot a változókban marad. Nincs `delay`, nincs ciklus
(`for`/`while`); vannak él- és időzítő-függvények. Egy loop-körben legfeljebb EGY program fut (atomian,
megszakítás nélkül) VAGY egy betöltés történik. Minden parancs a proxy-rétegen (`IoCmd*`) megy — a
védelem / csatoló / kimenet-időzítő érvényesül; a program nem tud többet, mint egy gomb. Ez a fejezet
AI-nak odaadható teljes nyelv-referencia. Oldal: `/prog` (editor/admin), menü: Program.

### 10/E.6 Ext-RS485 Modbus RTU mester – értelmező-tábla (/modbus, modbus.json, mbval.json) **[4.16.0+]**

**[4.20] A SZEREP FUTÁSIDEJŰ:** az Ext-RS485 vas (genconfig `dmx` | `modbus` | `rs485` = `MYIO_EXP_RS485_MASK` jelöltek, `MYIO_RS485_PANEL_N`) tényleges szerepét az ID ptype-ja mondja
(20 DMX / 22 Modbus; `ExpIsDmx`/`ExpIsModbus` = `ExpSeenPtype`, a relinkkel frissül; az M4 az ID-ből állítja a DMX-poolt / a lapozott SENS-t); a genconfig típusa csak az alap a még nem
látott címen (`rs485` alapja Modbus). A Modbus árnyék/név-táblák sorszáma az RS485-jelöltek közt (szerep-független, a DMX-szerepben lévő panel nevei is megmaradnak); a `modbus.json`/`dmx.json`
`expt` a futásidejű típust adja (3 DMX / 4 Modbus), a `/expander` `exp_t` a konfig-típust (5 = rs485). Panel-fw 0.5 = univerzális kép (`make exprs485`): rec 0 = szerep + DMX-cfg (12 B), rec 1 = Modbus-tábla;
szerepváltás `exs_role*<cím>*<ptype>=1` (lásd 10/E). Genconfig: `expanders[].type: "modbus"` → `MYIO_EXPT_MODBUS 4` + `MYIO_EXP_MODBUS_MASK` + `MYIO_MODBUS_PANEL_N` (= RS485-jeloltek száma [4.20]);
`MYIO_EXP_GW_MASK = KNX|DALI|DMX|MODBUS`. Terv: `MODBUS_PLAN.md`; panel-fw `expmodbus` 0.1 / 0.2 (A/B polaritás) / 0.3 (auto-SDM) / 0.4 (tábla v2: 16 blokk / 64 mező / 32 író-slot, push-író-slot) (`MyIO_Exp16/app/src/modbus/`,
ugyanaz a vas, mint az Ext-DMX), expbus `0x10` (STATUS / CFG_RD / CFG_WR / TAB_RD / TAB_WR / VAL_RD / RAW_START / RAW_RES /
SCAN / SCAN_RES), ptype 22, POLL-státusz `EXPBUS_ST_MB_UNSYNC 0x0100`. **Nincs új RPC**: a tábla a raw-úton (expRaw), az
értékek a 0x0B SENS úton; a SENS `flags` b4..7 = tízes **exponens** (érték = val10 × 10^exp), az M4 `MyioSensEntry.exp`
(volt `_pad`) mezőben adja át, az M7 `IoBusPumpSens` skáláz → `SenSetValue`. M4 SENS-tükör 16 → 32 slot/panel (PÁROS flash).

**Modell (a panel cfgstore rec 1-e, 520 B):** `bus_cfg` 8 B `[baud-kód, keret, timeout×10 ms, retry, gap ms, flags(b0 DE aktív-low, b1 A/B csere, b2 A/B automatikus, b3 NO_AUTO_SDM), rsv, rsv]`
(b1/b2 **[panel-fw 0.2+]**: b1 = fix csere szoftverből (USART TX+RX inverzió), auto módban a kezdő polaritás; b2 = ha minden élő blokk
hallgat, a panel vált, érvényes válasznál rögzít, rögzítés után csak ha mind STALE; szűz panel alapja b2 = 1;
b3 **[panel-fw 0.3+]** = TILTJA az auto-SDM-et: alapból (0) teljesen üres táblánál 5 s után a panel Eastron-mérőt keres az 1-es címen
(a mostani cfg, majd 9600/2400/19200/4800/38400/1200 · 8N1/8E1/8N2, AUTO_AB mellett mindkét polaritás; aláírás FC4 0x0000 U 50..500 V +
0x0046 f 40..70 Hz), találatkor a tábla: blokk FC4 0x0000×42 (P/U/I/S/Q/PF/szög × 3 fázis → target 201..221; a fázisszám a típuskódból: FC3 0xFC02, egyfázisú kód 0x20/0x30/0x79 → csak L1, minden más/kivétel → 3 fázis;
a 42-es blokkra kivételnél 4 kis blokk U/I/P/PF) + FC4 0x0046×6 (f, import, export kWh, cél nélkül), mentve; kudarc: 30 s múlva újra;
keresés közben CFG_RD a keresés előtti cfg-t adja, RAW/SCAN vagy tábla-írás leállítja);
**blokk** 8 B × 8 `[slave, func 1..4, start u16 LE (0-alapú), count, period (s; b1-gyel ×100 ms), flags(b0 en, b1 **[4.22, panel-fw 0.7+]** GYORS = a periódus ×100 ms, 0,1..25,5 s), rsv]`;
**mező** 8 B × 32 `[blk (0xFF üres), ofs, dtype (0 -,1 u16,2 i16,3 u32,4 i32,5 f32,6 u64,7 i64,8 f64,9 bit,10 bool), mod (b0..1 sorrend ABCD/CDAB/BADC/DCBA, b4..7 bit-index), scale i8, sf (0xFF nincs), target (usens-id 1..SENQ, vagy **[4.18.13+]** SDM-változó 201..221 = 201 + metrika·3 + fázis−1, metrika 0 P W, 1 U V, 2 I A, 3 S VA, 4 Q var, 5 PF, 6 szög °; a vezérlő a régi SDM-skálára vált: P egész W, PF ×100, a többi ×10 → `SdmSetFromBus`, a metrika runtime aktív), flags(b0 en, b1 invert)]`;
**író-slot** 12 B × 16 `[slave, func 5/6/16, reg u16, dtype, mod (b0..1 sorrend, b4 leképzés 0 be/ki → off/on, 1 szint → lo..hi; b5 **[panel-fw 0.4+]** PUSH = a bemenet a vezérlő WR_SET-je, nem a raszter), off/lo u16, on/hi u16, period s, flags(b0 en, b1 invert)]`.
**[4.19.0 + panel-fw 0.4]** Keret **16 blokk / 64 mező / 32 író-slot** (régi panel 8/32/16; a vezérlő a STATUS-ext-ből tudja: `[STATUS][1]` → 40 B, `[32..33]` blk_ok u16,
`[34..36]` blokk/mező/író-slot keret, `[37]` szerep (ptype), `[38]` képességek b0 auto-SDM, b1 WR_SET, b2 SENS-lapozás, b3 J13-híd, b4 **[4.22]** FAST_BLK = gyors blokk + ST_SENS_NEW). Blob v2 1032 B (a v1-es 520 B-os betöltéskor migrál).
**[4.22 + panel-fw 0.7] GYORS SDM-ADAT (MODBUS_PLAN 8.3/6):** a panel bármely mező rev-léptetésekor a POLL-státuszba teszi az `EXPBUS_ST_SENS_NEW 0x0200` bitet (a SENS-kör első lapjának – start 0 – kiadásakor törli);
az M4 expsched erre a SENS-kört 100 ms-on belül indítja (`EXPSCHED_SENS_FAST_MS`, nem az 1 s-os ütemben), és a szenzor-tükör rev-változásakor a snapshot `sensGen8` bájtját (volt `dispPad`, méret/proto változatlan)
lépteti; az M7 `IoBusPumpSens` a `sensGen8` változására azonnal `getSens`-t hív (`?m4.` → `sensKick`). Régi M4 0-t ad → 1 s-os pumpa. Eredő késés a mérő regiszter-frissítése után ~0,1–0,15 s (volt 1,5–3 s).
SENS-lapozás: `[0x00][start]` → `[n][≤32 rekord, id ≥ start][köv. lap kezdete, 0 = vége]` (az M4 a Modbus-címeken lapoz, 64 slot/cím). **WR_SET** `0x08`:
`[op][n ≤ 16][n × {k, szint 0..255}]` → a push-slotok bemenete (k ≥ 16 csak push lehet; az első WR_SET-ig nem ír, a szint nem perzisztens).
Mező k → SENS id k; író-slot k ← a panel 16-os raszter-blokkjának k. csatornája (P-id 2000+(cím−1)·16+k+1, SETOUT-raszter).
Nevek a vezérlőn: `modbus.jsn` `{"modbus":{"v":1,"p":[{"a","n","pr","f":[32],"w":[16]}]}}`.
**[4.19.1]** Eszköz-rekordok (név + sablon slave-címenként, max 16/panel) ugyanitt: `"da":[cím…],"dn":[név…],"dt":[sablon-id…]` (párhuzamos tömbök, csak a foglalt rekordok);
a `"s"` (push-források) és a `"f"`/`"w"` tömbök a 64/32-es kerethez. **[4.30]** `"dl":[LOST-idő s…]` (a `da`-val párhuzamos; 0 = alap).

**`modbus.json`:** `{"modbus":{"expq","expt":[0/1/2/3/4…],"senq","pcaq","sq","usmin":9,"sdm":1 [4.18.13+],"msg","panels":[{"a","on","ld" (árnyék beolvasva),
"pend" (auto-SAVE vár),"name","preset","st":[32/40 B STATUS]|null,"cap":[blokk,mező,író-slot] [4.19],"feat" [4.19] (b3 = J13-port/híd [4.21]),"j13" (STATUS-ext [39] = EXPBUS_J13ST_* élő állapot [4.21]),"cfg":[8],"blk":[[8]×cap0],"fld":[[8]×cap1],"wr":[[12]×cap2],"ws":[elem-ID×cap2] [4.19],
"val":[[f32,st,age s]×cap1],"fn":[cap1 név],"wn":[cap2 név],"dev":[{"a":slave,"n":név,"t":sablon-id,"l":LOST-idő s [4.30]}…] [4.19.1],"ds":[…],"rst":[…] [4.30, 10/E.8],"raw":{"st","slave","func","d":[…]}|null,"scan":{"st","cur","f":[…]}|null}]}}`.
STATUS: `[1]` flagek (b0 RUN, b1 DIRTY, b2 BUS_OK, b3 RAW_BUSY, b4 SCAN_RUN, b5 UNSYNC, b6 MASTER_LOST, b7 AUTO_SDM **[panel-fw 0.3+]** = keresés fut, `[24..25]` = az épp próbált baud/keret), `[2..3]` kérés, `[4..5]` ok,
`[6..7]` timeout, `[8..9]` CRC, `[10..11]` kivétel, `[12]` blk_ok bitmap, `[13..15]` utolsó kivétel kód/slave/func, `[16..19]` uptime s,
`[20..23]` ms az utolsó válasz óta, `[24]` baud-kód, `[25]` keret, `[26..28]` aktív blokk/mező/író-slot, `[29]` HAL-hiba,
`[30]` A/B-állapot **[panel-fw 0.2+]** (b0 most cserélt, b1 automatikus, b2 rögzítve, b7 = a panel ismeri; 0.1-en 0), `[31]` automatikus váltások. VAL st: 0 nincs, 1 OK, 2 STALE, 3 kivétel, 4 timeout.
**`mbval.json`** (2,5 s polling): `{"mbval":{"panels":[{"a","on","ld" [4.18.13+],"pend","st","val","ds","rst" [4.30]}]}}`. **[4.18.13+]** A `modbus.json` újraolvassa
az árnyéket, ha a STATUS `[26..28]` eltér az árnyékból számolttól (a panel auto-SDM-je maga írta a táblát); a lap online/offline-váltásra és
erre a változásra magától újratölt.

**POST-paraméterek** (EDITOR, `_ExpSettings.ino` → `_Modbus.ino`; a panel validál, a válasz hibakódja az üzenetben):

| Paraméter | Hatás |
|---|---|
| `mb_blk*<p>*<i>*<slave>*<func>*<start>*<count>*<period>=<flags>` | blokk írása (TAB_WR → árnyék, 8 s után SAVE); flags b0 = be, b1 = **GYORS** **[4.22, panel-fw 0.7+]** (a periódus ×0,1 s; a régi UI 0/1-et küld) |
| `mb_fld*<p>*<i>*<blk>*<ofs>*<dtype>*<mod>*<scale>*<sf>*<target>=<flags>` | mező írása (target 1..SENQ: az uszenzor engedélyezése; 201..221: SDM-változó **[4.18.13+]**) |
| `mb_wr*<p>*<i>*<slave>*<func>*<reg>*<dtype>*<mod>*<off>*<on>*<period>=<flags>` | író-slot írása (mod b5 = push) |
| `mb_ws*<p>*<k>=<elem-ID>` **[4.19]** | push-író-slot forrása: a vezérlő eleme (logikai kimenet/relé 1..RQ, PCA 2001+/4001+, FET 101+/201+; 0 = nincs) — modbus.jsn `s`; a vezérlő változáskor + 10 s-onként WR_SET-tel küldi (ExpRawStart, nem blokkol) |
| `mb_del*<p>*<tab 0/1/2>*<i>=1` | sor törlése (üres bejegyzés) |
| `mb_cfg*<p>*<baud>*<frame>*<timeout10>*<retry>*<gap>=<flags>` | busz-beállítás (CFG_WR, azonnal él); flags b0 DE aktív-low, b1 A/B csere, b2 A/B auto, b3 auto-SDM tiltva |
| `mb_save*<p>=1` / `mb_reload*<p>=1` / `mb_clr*<p>=1` | SAVE a panelen / árnyék újraolvasása / minden tábla ürítése + SAVE |
| `mb_raw*<p>*<slave>*<func>*<reg>*<count\|érték>=1` | nyers kérés (eredmény a modbus.json `raw`-jában) |
| `mb_scan*<p>*<from>*<to>*<func>*<reg>=1` | cím-pásztázás (eredmény `scan`) |
| `mb_n<p>_<i>=<név>` / `mb_w<p>_<i>=<név>` / `mb_pn<p>=<név>` / `mb_pr<p>=<preset-id>` | nevek (modbus.jsn) |
| `mb_dn<p>_<cím>=<név>` / `mb_dt<p>_<cím>=<sablon-id>` **[4.19.1]** | eszköz neve (≤ 24) / sablon-azonosítója (≤ 16) a slave-címhez (modbus.jsn da/dn/dt; üres név ÉS üres sablon = a rekord felszabadul; 16 rekord/panel) |
| `mb_dl<p>_<cím>=<s>` **[4.30]** | az eszköz LOST-ideje (0 = alap 30 s, különben 5..3600; a figyelő legalább a leglassabb blokk 3 periódusát + 2 s-ot veszi) – modbus.jsn `dl`; 0 + üres név + üres sablon = a rekord felszabadul |
| `mb_dev*<p>*<régi-cím>*<új-cím>=1` **[4.19.1]** | eszköz átcímzése (új 1..247: a régi cím minden blokkja és író-slotja az újra, a név-rekord vele) vagy törlése (új 0: a blokkok mezői + a blokkok + az író-slotok üresek, nevük és push-forrásuk törlődik, a rekord felszabadul); a panel validál |

**Sablon-könyvtár [4.19.1]** (v2 – meta-adatok, azonosító aláírás, beküldés, adatlap: **10/E.7**; a lap egy listában mutatja, forrás-csoportokkal): (1) beépített `js/modbus.js` `MB_PRESETS` (SDM120/230/630, XY-MD02 ellenőrzött; **[4.22]** `sdm630_fast` / `sdm120_fast` = a P-blokk 0,1 s-os gyors blokk, a többi 1–5 s; Deye, Growatt, Huawei, SunSpec 103 kiindulás);
(2) CDN: `<Host>modbus/index.json` = `{"v":1,"dev":[{"id","name","file","verified","vendor"}]}` + eszközönként `<Host>modbus/<file>` (Host = a Booster CDN-gyökere, alapból `https://okoslak.hu/ext2/`);
(3) saját: a vezérlő QSPI `/modbus/<id>.json` fájljai (lista `GET /fm.json?vol=q&dir=/modbus`, írás `PUT /modbus/<id>.json` – előtte `GET /fm_mkdir?vol=q&d=/modbus` –, olvasás `GET /modbus/<id>.json`, törlés `GET /fm_del?vol=q&f=/modbus/<id>.json`).
**Sablon-formátum** (mindhárom forrásban azonos): `{"id","name","vendor","verified":0|1,"baud":9600,"frame":0..3,"blk":[{"func","start","count","period","fast":1 (**[4.22]** a periódus ×0,1 s; FAST_BLK nélküli panelen s-ben megy)}],"fld":[{"b":blokk-index a sablonban,"ofs","dt","ord","bit","sc","sf","n","u","s":SDM-cél 201..221,"inv"}],"wr":[{"func","reg","dt","ord","mode":0 be/ki|1 szint,"off","on","per","n"}]}`
– a `*`-ra végződő név = nem ellenőrzött kiindulás. „Mentés sablonként” = ugyanez az eszköz soraiból (a web építi, `fld.n` a tárolt név). Alkalmazás = `mb_cfg` (ha kérik) + `mb_blk`/`mb_fld`/`mb_n` + `mb_wr`/`mb_w` (push, forrás nélkül) + `mb_dt`/`mb_dn` parancs-sor a szabad sorokra.
**Panel-tábla export** (web, JSON-letöltés): `{"myio_modbus":2,"panel","name","cfg":[8],"cap":[3],"blk":[[i,…8 B]],"fld":[[i,…8 B]],"wr":[[i,…12 B]],"ws":[[i,elem-ID]],"fn":[[i,név]],"wn":[[i,név]],"dev":[{a,n,t}]}`; import = `mb_clr` + a sorok ugyanarra az indexre (a kereten túliak kimaradnak) + nevek/források/eszközök (a blokk flags b0..1 – be + gyors – megőrizve **[4.22]**).
**ModbusVars (a /modbus var-blokkja) [4.19.1]**: `mb_q, mb_senq, mb_pcaq, mb_sq, mb_expq, mb_usmin, usens_description` + `mb_rq` (RQ), `mb_fq` (FQ, FETPWM-buildben, különben 0), `relay_description`, `PCA_description`, `fet_description` (FETPWM) – a push-forrás elem-választójához.

### 10/E.7 Modbus busz-felderítés, sablon-gyűjtemény v2, AI-munkarend (mbscan.json) **[4.29+, panel-fw 0.8+]**

**Mire való:** ha a Modbus-buszra ismeretlen beállítású eszköz kerül, a **panel** végigpróbálja a busz-beállításokat (8 sebesség × 4 keret × 2 A/B irány) és a
címeket, azonosítja, ami válaszol, és tényeket + tanács-kódokat ad. A vezérlő indít / becsültet / leállít, a futást a főciklusból **nem blokkolva** figyeli,
az eredményt JSON-ban adja (`mbscan.json`) és fájlba írja – ebből dolgozik a web-felület, a helyi MCP és bármely AI. Terv + vas-eredmények: `MODBUS_PLAN.md` 9.
Feltétel: vezérlő 4.29+, a panel STATUS-ext `[38]` b5 = `EXPBUS_MBFEAT_DISC` (panel-fw 0.8+; a `modbus.json` `feat` & 32). Licenc nem kell (a Modbus alapfunkció).

**Két mód:** **Keresés** (mód 0, ~1,5–2 perc): a már bekötött eszközök, a mostani beállítás minden címen, majd a 13 további gyakori beállítás mindkét A/B iránnyal a gyári
alapcímeken (1, 2, 3, 4, 5, 10, 16, 17, 100, 247) – találatnál azon a beállításon a teljes tartomány. **Mély** (mód 1, ~20 perc bizonyított A/B iránnyal, ~40 perc
anélkül): mind a 32 beállítás × 1..247; a találat azonnal látszik, és az első új eszköz beállításának végignézése után megáll (`FIRST_STOP`; a `CONTINUE` opcióval végigmegy).
Fázisok (`run.ph`): 1 hallgatás (idegen mester keresése; ha talál, a pásztázás **el sem indul**: állapot 4), 2 az ismert eszközök, 3 pásztázás (FC3 reg 0, 100 ms-os
válasz-timeout), 4 azonosítás (FC1..4-ujjlenyomat, FC 0x2B/0x0E Device ID, FC 0x11 Server ID, a próbalista olvasásai), 5 záró ellenőrzés (beragadt-e ismert eszköz).
**A futás alatt ezen a panelen a Modbus szünetel:** nincs lekérdezés és írás, a mezők 3 perc után `STALE`-re mennek, a RAW / SCAN „foglalt”; a végén a busz-cfg és a
polaritás visszaáll, az írók újraküldik a képüket. **Az SDM-változók (201..221) közben az utolsó mért értéken állnak** – nincs elavulás-jelzésük, a fogyasztás-szabályzó
(energia-menedzser, fogyasztás-vezérelt kimenetek) ezzel számol tovább, ugyanúgy, mint bármely más kommunikáció-kiesésnél.

**POST-paraméterek** (EDITOR; `_ModbusDisc.ino`):

| Paraméter | Hatás |
|---|---|
| `mb_disc*<p>*<mód>*<from>*<to>*<opts>=<maszk>` | indítás: mód 0 keresés / 1 mély; **mód + 128 = csak időbecslés** (nem indul, az eredmény a `mbscan.json` `est` / `estm` mezőjében, s); from/to 0/0 = 1..247; opts b0 `BOTH_POL` (mély: mindkét A/B irány akkor is, ha az egyik bizonyított), b1 `NO_LISTEN`, b2 `FORCE` (idegen mester mellett is), b3 `CONTINUE` (mély: az első találat után is), b4 `SLOW` (a pásztázás is a busz-timeouttal: lassú eszközök), b5 `FC4` (hallgató címen FC4-gyel is); maszk = kombó-bitek (baud-kód·4 + keret), 0 = a mód listája. Ha a lap / az AI nem küldött próbalistát, a vezérlő az alapot küldi |
| `mb_dstop*<p>=1` | leállítás: a részeredmény megmarad (állapot 3), a busz-cfg visszaáll |
| `mb_dprobe*<p>*<i 0..7>*<fc>*<reg>=<n>` | a próbalista i. helye: fc 1..4 (0 = törlés), n = 1..4 regiszter (FC1/2: 1..64 bit); a panel minden ÚJ eszközön lefuttatja, a válasz első ≤ 8 bájtja az eredménybe kerül. Futás közben nem írható. Az első saját hely után az alap-lista nem megy ki |
| `mb_dcn<p>=<szöveg ≤ 64>` | a szerelő megjegyzése: mit kötött rá (az eredménybe kerül; a próbalista sorrendjéhez és az AI-nak) |

**`mbscan.json`** (a felhős alagúton is): `{"mbscan":{"panels":[{"a","on","cap" (1 = a panel tud felderíteni),"est","estm" (az utolsó becslés s + a módja),"note",
"run":null|{"st" 1 fut / 2 kész / 3 leállítva / 4 nem indult: másik mester,"ph" 1..5,"pct","el","tot" (eltelt / becsült teljes s),"mode","opts","id" (futás-sorszám),"addr","baud","frame","pol" (a most próbált)},
"bus":{"baud","frame","pol"} (a keresés előtti beállítás),"ndev","nnew","fl","flags":[…],"hints":["H1"…],"sniff":null|{"baud","frame","pol","addr":[…]} (a hallott idegen forgalom),
"detail" (1 = a részletek is megvannak),"dev":[{"addr","baud","frame","pol","fl","new","known","ans","garbled","slow","stuck","fp":[FC1..FC4: 0 nem próbált / 1 ok / 2 kivétel / 3 hallgat],
"delay" (a leglassabb válasz, ms),"ok","bad","exc" (az első kivétel-kód),"idm","id":[gyártó, típus, verzió],"sid" (Server ID, hex),"pr":[{"i" (próba-hely),"st" 1 ok / 2 kivétel,"hex"}]}],
"stat":[{"baud","frame","pol","rx","err","ok","found"}],"probes":[{"i","fc","n","reg"}]}]}}`.
`flags` (a panel jelzői): `OTHER_MASTER`, `NOISE`, `SILENT`, `POL`, `OTHER_COMBO`, `KNOWN_LOST`, `KNOWN_STUCK`, `COLLIDE`, `NO_NEW`, `TRUNC` (16-nál több eszköz), `SLOW`, `PARITY`, `NEW_STUCK`, `FIRST_STOP`.
Eszköz `fl` bitek: 0x01 új, 0x02 ismert (a táblában van), 0x04 válaszol, 0x08 sérült válaszok, 0x10 lassú, 0x20 fordított A/B, 0x40 más beállítás, 0x80 a futás végére elhallgatott.
A lap a futás alatt 2,5 s-onként kéri; a részleteket (statisztika, azonosítók, próba-adatok) a vezérlő a futás végén olvassa ki a panelről (`detail` 0 → 1, néhány másodperc).

**Eredményfájl:** `QSPI /modbus/scan/last.json` (az előző három: `prev1.json` … `prev3.json`; futásonként egy írás, 1–3 KB): `{"mbscan":{"what","time":"ÉÉÉÉ-HH-NN ÓÓ:PP","fw","panel":{… mint fent …}}}`.
A felhős connectoron a `myio_file_read`-del olvasható. **Eseménynapló:** `System,MBDISC,START|FOUND|DONE|STOPPED|ABORT_OTHER_MASTER,<panel>,<részlet>` (a `FOUND` a mély keresésben is azonnal).
**Navbar-üzenet [4.29.1]:** `M73` = új eszközt talált a panel, `M74` = a keresés véget ért (kész / leállítva / másik mester miatt el sem indult) – aki más lapon van, az is látja.

**Tanács-kódok** (`hints`; a vezérlő számolja a jelzőkből, a szöveget a felület / az MCP adja):

| Kód | Mikor | Teendő |
|---|---|---|
| H1 | végigfutott keresés, új nincs, ismert eszköz válaszol | az új valószínűleg ugyanazon a gyári címen van: a régi(ek) A/B-jét kikötni, újra keresni, az újat átcímezni, visszakötni |
| H2 | sérült válaszok egy címről (`COLLIDE`) | két eszköz lehet egy címen: az egyiket kikötni |
| H3 | csak fordított polaritással válaszol, ismert eszköz nélkül | A és B felcserélve: A/B automatikus / cserélt, vagy a két eret megcserélni |
| H4 | néma vonal minden beállításon | táp, A/B, GND, lezárás; be van-e kapcsolva az eszköz Modbus-portja; valóban Modbus RTU-e |
| H5 | bájtok jönnek, érvényes keret nincs, semmi nem válaszol rendesen | listán kívüli sebesség / nem Modbus RTU / zavar → mély keresés |
| H6 | másik mester a buszon (`sniff` = a sebessége és a hallott címek) | két mester ütközik: külön busz / panel kell |
| H7 | az új eszköz más beállításon van, mint a busz | az eszközt átállítani, vagy a buszt erre állítani (`mb_cfg`) |
| H8 | lassú válasz | a busz-timeoutot emelni (≥ 1,5 × késés + 50 ms) |
| H9 | él, de a 0-s regiszterre kivételt ad | normális – a regisztertáblája kell |
| H12 | egy eszköz a futás végére elhallgatott (`KNOWN_STUCK` / `NEW_STUCK`) | beragadhatott a más sebességű keretektől: tápját ki-be kapcsolni |
| H13 | az új eszköz A/B-je fordítva van a többihez képest | azon az eszközön megcserélni a két eret |

**Vas-leletek** (SDM630, 2026-11-18): a 8N1 és a 8N2 a vezetéken nem különböztethető meg (egy eszköznek számít); más paritású kérésre az eszköz keret-hibás bájtokkal felel –
ez nem ütközés (sérült válasz csak ≥ 4 ép bájttal); fordított polaritáson minden kérés után 1 hibás bájt jön. Mérések: keresés 69–98 s; mély keresés más címre (2) és beállításra
(19200 8O1) átállított mérővel 929 s.

**Sablon-gyűjtemény v2** (`okoslak.hu/ext2/modbus/`, forrás `WEB_cdn/modbus/`; a beépített `MB_PRESETS` az internet nélküli tartalék, a kettő szerkezete azonos):
- **`index.json` v2** (a régi felület a `dev[]` `id`/`name`/`file`/`verified` mezőit olvassa – azok maradnak): `{"v":2,"dev":[{"id","name","file","verified":0|1|2,"vendor","model",
  "cat":"meter|inverter|heatpump|sensor|hvac|io|other","ver","date","author","manual" (http/https link),"bus":{"baud","frame":"8N1","addr" (gyári cím)},"wr" (író-slotok száma),"probe":[…]}]}`.
  `verified`: 0 = kiindulási pont (a listában `*`), 1 = közösségi, vason kipróbálva (a beküldő), 2 = a myIO vason kipróbálta.
- **Sablon v2** (a 10/E.6 formátuma + meta): `id` (a-z, 0-9, _ -, ≤ 16 = fájlnév), `name`, `vendor`, `model`, `cat`, `ver`, `date`, `verified`, `author`, `manual`, `addr`, `baud`, `frame`,
  `notes_hu` / `notes_en` (saját rövid összefoglaló: cím- és sebesség-átállítás menete, figyelmeztetések – gyártói PDF nem kerül a CDN-re), `probe[]`, `fw`, `blk[]`, `fld[]`, `wr[]`.
- **Azonosító aláírás** (`probe[]`, ≤ 8 elem): `{"fc":1..4,"reg","n","ofs" (szó a válaszon belül),"dt" (mint a mezőknél 1 u16 … 8 f64),"ord","sc" (×10^sc),"min","max"}` vagy `"in":[értékek]` vagy
  `"hex":"…"` (a nyers adat eleje) helyett; `"opt":1` = nem kizáró; `{"id":"regex"}` = a Device ID szövegeire (gyártó típus verzió, kis-nagybetű nem számít). **Illesztés:** egyező olvasás +1,
  egyező Device ID +3; ami a futásban nem szerepelt (`probes`), az semleges; a nem egyező vagy válasz nélküli olvasás kizár (kivéve `opt`); a legtöbb pont nyer, holtversenynél az ellenőrzöttebb.
  **Próbalista:** a gyűjtemény (+ a saját sablonok) aláírásaiból, elöl azoké, amelyekre a megjegyzés szavai illenek, aztán az ellenőrzöttek; azonos olvasás egyszer; a végén – ha fér – holding 0..1.
  A „Mentés sablonként” az eszköz élő értékeiből javasol aláírást (hihető feszültség 50..500 V + frekvencia 40..70 Hz, ezek híján hőmérséklet / pára) + a felderítés Device ID-je.
- **Író-slotos sablon** (parancsot is küld az eszköznek): a listában ⚠; alkalmazáskor az író-slotok **kikapcsolva** jönnek létre (`mb_wr … =0`) – a felhasználó választ forrást és kapcsolja be.
- **Beküldés:** a „Mentés sablonként” párbeszéd [Beküldés a myIO-nak] gombja letölti a `modbus_<id>.json`-t, a vágólapra teszi, és `mailto:sablon@myio.hu` levelet nyit (a levelező nem tud
  csatolni: a fájlt kézzel kell; a JSON csak ~1800 karakteres URL-ig megy a törzsbe). Közvetlen nyilvános feltöltés nincs. **Kurálás:** `python3 tools/mb_tpl_add.py <fájl | ->`
  (séma-ellenőrzés, duplikátum: azonos id → `--update` = új verzió, azonos gyártó + típus → `--force`; `--verified 2`; `--presets` = a beépítettek átvitele; `--check` – a `build_cdn.py` is futtatja).
- **Sablon-adatlap:** [Adatlap] gomb → nyomtatható összefoglaló (busz, megjegyzés, regisztertábla 0-alapú címmel + hexa + a kézikönyvek 4xxxx / 3xxxx jelölésével, író-slotok, aláírás);
  „Letöltés PDF-ben” = `window.print()`. A web-rész a lazy `js/mbtpl.js`-ben él (ha nem tölthető be, a mentés a régi két kérdéssel megy).

**MCP:** a helyi `myio-mcp`-ben a `MYIO_MODBUS_DISCOVERY=1` kapcsoló mögött (alapból KI; a felhős connector eszközlistája nem változik):
`myio_modbus_discover` – `action` `guide` (az alábbi munkarend) | `estimate` | `start` (`mode` search / deep; `note`; `from` / `to`; `both_ab`, `slow`, `fc4`, `keep_going`, `force`; a mély keresés
csak `confirm=true`-val indul) | `stop` | `status` | `wait` (az első új találatig / a futás végéig / `timeout_s`-ig vár; `known_new`) | `result` (eszközök, nyers próba-adat, tanácsok szöveggel, illő sablon, következő lépés);
`myio_modbus_templates` – `list` (`query`) | `get` (`id`) | `apply` (`id` vagy `template`, `panel`, `slave`, `bus`, `to_sdm`; az írók kikapcsolva) | `save` (saját sablon a vezérlőre: `from_slave` = az eszköz soraiból,
vagy teljes `template`; `notes_hu` / `notes_en`, `manual`, `tested`); `myio_reference topic=modbus` = a munkarend + ez a fejezet. A gyűjtemény címe: `MYIO_MODBUS_CDN` (a csomagban pillanatkép a tartalék).

**AI-munkarend** (az asszisztensnek; a vezérlő és a panel nem böngészik és nem fordít – tényt gyűjt és tanácsot ad):
1. Kérdezd meg a szerelőt, mit kötött be (gyártó, típus, mi áll a címkén), és mit szeretne tőle (mely értékek, kell-e vezérlés).
2. Nézd meg a gyűjteményt (`myio_modbus_templates action=list query=…`). Ha van sablon → 6. lépés.
3. Indíts **Keresést** (`myio_modbus_discover action=start note="…"`): ~1,5–2 perc, közben azon a panelen szünetel a Modbus – előtte mondd meg. `action=wait` szól, amint új eszköz jelenik meg vagy vége; utána `action=result`.
4. Kövesd a tanácsokat (H1: a régi eszközt kiköttetni, újra keresni, az újat átcímezni; H3 / H13: A/B; H4: bekötés, táp, Modbus-port; H6: másik mester; H7: más beállítás; H12: táp ki-be).
   Ha a Keresés nem talál újat: a **Mély keresés előtt kérdezz rá** – `action=estimate mode=deep` megmondja az időt (20–40 perc); csak igen után indítsd (`confirm=true`). Bármikor leállítható, és az első új eszköznél magától megáll.
5. Ismeretlen eszköz: keresd meg a kézikönyvét / regisztertábláját a neten (a saját webkeresőddel), és foglald össze a felhasználó nyelvén: busz-beállítás, a cím és a sebesség átállítása, regisztertábla, írható regiszterek, figyelmeztetések.
6. 2–3 regisztert igazolj nyers olvasással (`myio_modbus_set action=raw`), mielőtt bármit felépítenél (hihető érték: ~230 V, ~50 Hz, értelmes hőmérséklet …). A címek 0-alapúak (a kézikönyvek 40001-e = holding 0).
7. Építsd fel a táblát: sablonból (`myio_modbus_templates action=apply`) vagy kézzel (`myio_modbus_set action=block / field`), és kösd a mezőket univerzális szenzorokhoz a felhasználó igénye szerint.
   A sablonból létrejött író-slotok KIKAPCSOLTAK: csak akkor kapcsold be, ha a felhasználó a regiszterét megerősítette. **Eszköz-regiszterbe (nyers FC5/6/16, író-slot) csak a felhasználó kifejezett igenjével írj.**
8. Mentsd sablonként megjegyzéssel (`myio_modbus_templates action=save`; `notes_hu`: cím- és sebesség-átállítás, mire kell figyelni; `manual` = link; `tested=true` csak ha az értékeket a valódi eszközön ellenőriztétek).
9. Ajánld fel a beküldést: a `/modbus` lapon az eszköz kártyáján „Mentés sablonként” → „Beküldés a myIO-nak” (levél a sablon@myio.hu címre, a fájlt kézzel kell csatolni). A gyűjteményt a myIO kurálja – magától semmi nem megy fel.

### 10/E.8 Modbus-eszköz kiesése és visszatérése (Flow, Script, MQTT, napló) **[4.30.0, panel-fw 0.9+]**

**Elv:** a firmware TÉNYT ad (eszköz-állapot + LOST/BACK esemény), a reakciót a felhasználó építi Flow-ban vagy Scriptben (pl. ahol az SDM
visszwatt-védelmet lát el, ott a fogyasztót kell lekapcsolni). Beégetett beavatkozás nincs; egyetlen kivétel a **tartás** (lent).

**Eszköz** = slave-cím egy Modbus-szerepű panelen, amelyre engedélyezett OLVASÓ blokk mutat (a csak-író eszköz állapota ismeretlen; legfeljebb
16/panel). A vezérlő (`_ModbusDev.ino`) 2 s-onként, nem blokkolva kéri a panel **STATUS-ext2**-jét (`0x10 [0x01][0x02]` → 60 B, panel-fw 0.9+:
`[0..39]` = STATUS-ext, `[40..41]` blk_exc u16 (az i. blokk utolsó válasza Modbus-kivétel volt), `[42..57]` blokkonként az utolsó **életjel**
kora s-ben (érvényes keret: OK VAGY kivétel; 0..253, 254 = ≥ 254 s, 255 = a blokk-sor óta még nem jött / nem élő), `[58]` reset-ok
(`EXPBUS_RSTF_*`: b0 IWDG, b1 NRST-láb, b2 szoftver, b3 POR), `[59]` IWDG-resetek száma; képesség: STATUS-ext `[38]` b6 `EXPBUS_MBFEAT_ALIVE`;
régi panelen a vezérlő a `blk_ok` bitmapből dolgozik – ott a kivétel nem életjel). Az árnyék (blokk/mező-tábla) bootkor a háttérben is betöltődik.
- **LOST:** ha a legfrissebb életjel kora eléri a **LOST-időt** (eszközönként: `mb_dl`, alap 30 s; legalább a leglassabb blokk 3 periódusa
  + 2 s). A panel kiesése ugyanígy hat (nincs STATUS → nincs életjel). Az ismeretlen (bootóta nem jelentkezett) eszköz is LOST lesz a LOST-idő után.
- **BACK:** a LOST eszköz első, 5 s-nál frissebb életjele. Az első életjel (ismeretlen → online) csendes.
- **Busz-felderítés / cím-SCAN alatt** (STATUS `SCAN_RUN`) az élő eszközök nem eshetnek ki; utána a teljes LOST-idő kell.
- **Csak friss tényből:** online panelnél LOST-döntés csak 10 s-nál frissebb STATUS-válasz után (a panel saját kor-adatából), offline panelnél
  (az M4 szerint) az utolsó életjel óta eltelt időből. Loop-elakadás (pl. OTA-staging, SD-gond), foglalt raw-út vagy álló M4 alatt nincs döntés –
  utána az első STATUS dönt (így egy hosszú elakadás nem ad hamis LOST + BACK párt és nem süti el a flow-kat).

**`ds`** (`modbus.json` + `mbval.json` panel-objektumában): `[[slave, állapot 0 ismeretlen/1 online/2 LOST, kor s (−1 = még nem jött),
utolsó LOST/BACK ideje (a vezérlő `now()`-ja: HELYI idő unix-számként, 0 = még nem volt), LOST-idő s], …]`; **`rst`** = `[reset-ok, IWDG-szám]`
(STATUS-ext2 `[58..59]`; régi panelen `[-1,-1]`). A Flow-lap var-blokkja: `flow_mb=[[panel, slave, "név"], …]` (az `mbdev`-kártya választója).

**Események** (állapotváltáskor): evlog `System,MODBUS,LOST,<panel>,<slave>,<név>` / `System,MODBUS,BACK,<panel>,<slave>,<név>,<kiesés s>`
(a panel watchdog-újraindulása után az első STATUS-ext2-nél, resetenként egyszer – a kulcs a panel IWDG-számlálója: `System,MODBUS,PANEL_RESET,<panel>,0,IWDG,uptime=,n=`); navbar **M75** (kiesett) /
**M76** (visszajött); MQTT `<base>/mbdev/<panel>/<slave>/status` = `online|offline` (retained; ismeretlent nem küld; minden (újra)csatlakozáskor
újra); Flow `mbdev` WHEN-trigger (10/D).

**Lekérdezés:** Flow AND `mbdev` (10/D); Script `mbdev(panel, slave)` → 1 / 0 / NaN, `mbage(panel, slave)` → s az utolsó életjel óta / NaN (10/G.6).
**Érvénytelenség:** a kiesett eszköz mezőiből töltött uSzenzorok LOST-nál azonnal STALE-re mennek (`sen_State` = 2: `sens()` NaN; beállított
failsafe-nél az első billentés azonnal; evlog `System,USensor,HIBA-forras kiesett,<id>`; visszaút: az első friss érték); egy SDM-változó (201..221)
érvénytelen, ha minden Modbus-forrás-mezőjének eszköze LOST (`sdm()` NaN). **Tartás (user-döntés):** amíg egy SDM-változó forrása kiesett, a
fogyasztás-szabályzó (Energiamenedzser) nem lép, és az SDM-aktivátoros (201..221) relé/FET/PCA-kimenetek nem értékelnek – a Flow/Script
beavatkozását nem írják felül; BACK után a mért értékkel folytatják.
**Panel-oldal (fw 0.9):** kiesett slave (minden élő blokkja ≥ 3 kimaradt kör; csak-író slave-nél minden író-slotja ≥ 3 kudarc): az írásai 2 s helyett
10 s-onként próbálnak; az első érvényes válaszára MINDEN író-slotja újraküldi a képét; STALE → OK változatlan értékkel is `rev++` (a vezérlő
uSzenzora azonnal friss). IWDG (~1 s) élesítve; `CFG 0x04 [0x7E][1][1]` (`EXPBUS_CFG_TEST_HANG`) = IWDG-próba (a panel ~1 s múlva újraindul).

**Ragadós háttér-üzenet [4.30]** (minden modulra): a háttérből (nem kérés-kontextusból) beállított navbar-kódot (M59 Flow, M60 SG, M61–M63 QSPI,
M64/M65 riasztó, M66/M67 program, M68–M70 MIA, M73–M76 Modbus) a kérés-végi törlés NEM viszi el, amíg egy lap ki nem rajzolta (a `message=`
változó kiment), legfeljebb 60 s-ig – korábban a nyitott lap JSON-pollja (pl. `mbval.json` 2,5 s) mindet lenyelte. Egyszerre egy kód tartható.

### 10/E.9 Inverter Menedzser – a „myIO inverter” (/inv, inv.json, inv.jsn) **[4.40.0+; vezérlés: 4.42.0+]**

**Mi ez:** az inverter(ek), az akku és a mérők adatai egy egységes mezőkészletben, bármilyen Modbus-eszközből összekötve
(`_InvCtl.ino`, a mag: `inv_core.h/.cpp`). **A 4.40.0–4.41.x csak olvas; a 4.42.0-tól kézi módokkal ír is (lásd lent: Vezérlés) – gyári alapon a
vezérlés tiltva és árnyék mód van, tehát frissítés után sem megy ki írás, amíg valaki nem engedélyezi.**
RS485-busz nélküli buildben a lap és az `inv.json` él, de `"na":1`-et ad (nincs Modbus-út).

**Mezők** (egységek: kW, V, A, %, Hz, kWh; előjel: `bat_p` + = kisütés, `grid_p` + = vétel):
`soc`, `bat_p`, `bat_u`, `bat_i`, `pv_p`, `grid_p`, `load_p`, `grid_i` / `grid_u` / `load_ph` (L1–L3), `grid_f`, `state`,
`grid_ok`, `pv_day`, `imp_day`, `exp_day`, `load_day`, `chg_day`, `dis_day`.

**Bekötés – `inv.jsn`** (a gyökérben; hardverfüggő, NEM slot; feltöltés: `PUT /inv.jsn`, utána `inv_reload=1`):

```json
{ "name": "Deye", "dev": 1, "ctl": "deye_3f", "fuse": 25,
  "soc":    { "src": "1:588" },
  "bat_p":  { "src": "1:590", "k": 0.001 },
  "pv_p":   { "src": ["1:672", "1:673"], "k": 0.001 },
  "grid_p": { "src": "2:52", "k": -0.001, "bak": "1:625", "max": 15 },
  "grid_i": { "src": ["2:6", "2:8", "2:10"] },
  "grid_ok":{ "src": ["1:598", "1:599", "1:600"], "min": 180 },
  "load_p": { "calc": "pv_p + bat_p + grid_p" },
  "pv_day": { "calc": "integral(pv_p)" } }
```

- `src`: `"cím:regiszter"` vagy `"panel:cím:regiszter"` = a Modbus-tábla egy élő mezője (a blokk slave-címe + blokk-kezdet + mező-eltolás,
  0-alapú drót-cím); panel nélkül az első Modbus-panel, amelyiken megvan. Lista: összeg (legfeljebb 4 forrás), a fázis-mezőknél L1–L3.
  Rövid alak: `"soc": "1:588"`.
- `k`: szorzó a mező **mérnöki** értékére (a tábla skálája után): W → kW = 0.001; negatív = előjelfordítás.
- `bak`: tartalék forrás (`"cím:reg"`, lista, vagy `{ "src":…, "k":… }`; saját `k` nélkül a fő szorzó él).
- `calc`: mezők összege / különbsége (`"pv_p + bat_p + grid_p"`), vagy `integral(x)`, `integral(+x)`, `integral(-x)` = napi kWh a
  teljesítményből (éjfélkor és újraindításkor nulláról). Ha `src` is van, az az elsődleges.
- `max`: elavulási idő s (alap: a mező blokk-periódusának 3-szorosa, legalább 10 s). `min`: a `grid_ok` küszöbe (minden forrás ≥ min).
- `ctl`: a képesség-recept neve (ma: `deye_3f`, `deye_3f_hv`) vagy `null` = csak mérés. `dev`: a vezérelt inverter Modbus-címe
  (`1` vagy `"panel:cím"`; alap: a `soc` forrásáé). `fuse`: főbiztosíték A. Ismeretlen kulcsot az olvasó átlép.
- Hibás fájlnál `inv.json` → `"cfg":2`, `"err":"<mező>: <ok>"`.

**`GET /inv.json`** (szerkesztői jog; csak a gyorstárból, a válasz közben nincs buszforgalom):

```json
{"inv":{"v":1,"fw":"4.40.0","en":1,"sw":[0,1],"cfg":1,"err":"","name":"Deye","ctl":"deye_3f","ctlk":1,"fuse":25,"t":1796380000,
 "dev":[2,1,1,1],
 "f":{"soc":[1,1,800,[62.000]],"grid_i":[1,1,300,[6.100,2.400,2.000]],"load_p":[1,3,2500,[4.700]]},
 "s":[["1:588",2,1,1,1,62.000,800,2000]],
 "rd":{"pg":4,"ok":1234,"lost":1,"busy":3,"tx":[14200,15800,41200],"rnd":[71,118]},
 "bak":{"st":0,"mode":0,"pct":0,"have":1,"t":1796380000,"sn":"2107117509","dev":1,"snok":0,"n":104,"nd":0,"d":[],"err":""},
 "log":1796380200}}
```

- `lic` **[4.42.4]**: 1 = a licenc tartalmazza (0-nál a válasz csak `{"v":1,"lic":0,"en":0,"cfg":0}`); `en`: Menedzser be;
  `sw`: `[vezérlés engedélyezve, árnyék mód]` (4.42.0-tól él; gyári alap `[0,1]`); `cfg`: 0 nincs `inv.jsn`, 1 rendben, 2 hibás;
  `ctlk`: a recept ismert-e; `dev`: `[panel, cím, állapot (1 online, 0 kiesett, -1 nem tudni), mp az utolsó életjel óta]`.
- `f` (csak a bekötött mezők): `"név":[állapot, honnan, kor ms, [értékek]]` – állapot: 1 rendben, 2 elavult, 3 még nincs adat,
  4 a forrás nincs a Modbus-táblában; honnan: 1 forrás, 2 tartalék forrás, 3 számolt. **Nem „rendben” állapotnál az érték-lista üres**
  (kivétel: az integrál megtartja az addigi összeget).
- `s` (források): `["cím:reg", panel, mező-sorszám (-1 nincs), minta-állapot (a panel VAL_RD kódja: 1 OK, 2 STALE, 3 kivétel, 4 timeout), van-e érték, érték, kor ms, blokk-periódus ms]`.
- `rd` (az érték-út mérése): `pg` = VAL_RD lapok / kör, `tx` = egy raw-tranzakció ideje µs `[utolsó, átlag, legnagyobb]`, `rnd` = egy kör ideje ms `[utolsó, legnagyobb]`.
- `bak`: `st` 0 nincs futás / 1 fut / 2 kész / 3 hiba; `mode` 1 kiinduló mentés, 2 összevetés; `have` 0 nincs fájl / 1 van / 2 nem olvasható;
  `nd` = eltérő regiszterek száma, `d` = az első 8: `[regiszter, mentett (vagy 1. olvasás), mostani (vagy 2. olvasás)]`; `snok` 1 egyezik / 2 MÁS inverter.

**Parancsok** (`POST`, szerkesztői jog): `inv_en=0|1` (EEPROM 51, eszközszintű), `inv_reload=1` (az `inv.jsn` újraolvasása),
`inv_bak=1` (kiinduló mentés: a recept tartományai nyers FC3-mal, ≤ 27 regiszter / kérés, **kétszer** olvasva; csak egyezésnél íródik az
`inv/bak/base.jsn`, ideiglenes fájl → visszaolvasás → átnevezés; meglévő fájlt **nem** ír felül), `inv_bak=2` (újraolvasás + összevetés a mentéssel).
Deye-tartományok: 0–28, 104–146, 148–177, 178, 191 (104 regiszter, 8 kérés / olvasás).

**Mentés-fájl:** `{"inv_bak":{"v":1,"ctl":"deye_3f","dev":1,"sn":"…","t":<unix>,"fw":"4.40.0","n":104,"r":[[0,[…29 érték]],[104,[…]],[148,[…]],[178,[x]],[191,[y]]]}}`.

**Napló:** `inv_log/i_ÉÉHHNN.csv`, negyedóránként egy sor: `idő, soc %, napelem W, akku W, hálózat W, fogyasztás W` (a negyedóra átlagai),
`pv_day, imp_day, exp_day, load_day, chg_day, dis_day` (kWh), `lefedettség %`; a nem bekötött / adat nélküli oszlop üres.

**Vezérlés – kézi módok [4.42.0+]** (INVERTER_PLAN 4.2, 5., 6.). A Menedzser az inverternek **csak az időzítő-tábláját** írja (Deye: engedély 146,
sávkezdetek 148–153, cél-töltöttség 166–171, jelzők 172–177 bit0 = hálózati töltés), FC16-tal; emellett a próba-regisztert (104, ugyanarra az
értékre), az órát (62–64) és TÖLT-nél a 130-at (hálózati töltés engedély, ha tiltva volt). **Tiltott: 80, 179, 228**; a 142-t (munkamód) nem írja.
Minden írás előtt az **írás-kapu** dönt (`inv_gate`), utána visszaolvasás + összevetés; hibás / elveszett válasz után nincs vak újraküldés
(visszaolvas, és csak eltérésnél ír még egyszer). Egy módváltás 2 írás (148–153, majd 166–177).

- **A mód magától lejár:** az inverterbe csak a mostani sáv kerül `[most − előtét, terv szerinti vég + ráhagyás)`, 5 percre kerekítve, az
  **inverter órája** szerint; a többi idő az *alap*. A terv szerinti végen a vezérlő visszaírja az alapot (újraindítás után 2 perc türelmi
  idővel); ha a vezérlő kiesik, az inverter a sáv végén maga tér vissza az alapra.
- **Idegen átállítás:** ha a tábla nem az, amit a Menedzser utoljára hagyott (kijelző, telepítő, más app), automatikusan nem ír bele –
  a lejárat is csak nyugtáz; kézzel: `inv_accept=1` (admin) vagy `inv_force=1` a mód-kérés előtt.
- **Állapot:** `inv/state.jsn` (próba-írás, futó mód, lejárat, az utoljára hagyott tábla; csak a kiinduló mentés sorozatszámával érvényes).
- **Paraméterek:** `slot_N/invmgr.jsn` (feltöltés: `PUT`, utána `inv_mgr=1`): `{"invmgr":{"res":20,"base":0,"base_x":80,"pad":15,"lead":5,"chg":80,"wr_h":12,"dur":120,"clk":1}}`
  – `res` tartalék % (5–95), `base` 0 önfogyasztás / 1 tartalék-őrző `base_x` %-ig / 2 a telepítő programja (kiinduló mentés) / 3 marad a mód,
  `pad` ráhagyás perc (0–60), `lead` előtét perc (0–15), `chg` a TÖLT alap célja %, `wr_h` óránkénti írás-keret (1–60; az alapra / a mentésre
  visszatérő írást nem fogja meg), `dur` alap időtartam perc (5–1350), `clk` az inverter órájának napi igazítása (0/1).

**`inv.json` → `"c"`** (csak ha a recept írni tud):

```json
"c":{"wr":1,"gate":0,"trial":1,"wmax":12,"mode":[3,20,1796470898,1105,1155],"exp":[1,0],"bud":[2,12,9],"rej":[0,0],"sn":"2410090592",
 "clk":[1,1,1,-57,12,2026,12,5,11,10,47,1],"gchg":1,
 "tou":{"age":38,"en":255,"s":[140,615,1105,1155,1630,2105],"p":[12000,12000,12000,12000,12000,12000],"soc":[80,80,20,80,80,80],"f":[1,1,0,1,1,1]},
 "bl":{"en":255,"s":[100,500,900,1300,1700,2100],"p":[12000,…],"soc":[80,…],"f":[1,…]},
 "job":{"k":6,"st":2,"auto":0,"sh":0,"skip":0,"gate":0,"ph":12,"t":1796469100,"ms":1345,"wrote":2,"m":[3,20,30,1105,1155],"err":"",
        "w":[[148,6,1,1,[140,615,1105,1155,1630,2105]],[166,12,1,1,[80,80,20,80,80,80,1,1,0,1,1,1]]],"rb":[]},
 "mgr":{"st":1,"slot":0,"err":"","res":20,"base":2,"base_x":80,"pad":15,"lead":5,"chg":80,"wr_h":12,"dur":120,"clk":1}}
```

- `gate`: mit mondana most a kapu egy időzítő-írásra – 0 mehet, 1 árnyék mód, 2 a vezérlés nincs engedélyezve, 3 nincs írni tudó recept,
  4 nincs kiinduló mentés, 5 más inverter (sorozatszám), 6 még nem volt próba-írás, 8 elfogyott az óránkénti keret. `trial`: volt sikeres próba-írás.
- `mode`: `[mód (0 nincs, 1 TÖLT, 2 TART, 3 MERÍT), cél %, terv szerinti vég (unix, a vezérlő helyi ideje, mint a "t"), a sáv kezdete, vége (ÓÓPP, az inverter órája)]`.
- `exp`: `[van „utoljára így hagytuk” tábla, idegen átállítás]`; `bud`: írások `[az utolsó órában, óránkénti keret, ma]`.
- `rej`: az utolsó elutasított kérés `[ok, kora mp]` – 1 fut már egy művelet, 2 nincs recept, 3 a port offline, 4 a vezérlés tiltva, 5 nincs mentés,
  6 a vezérlő órája nincs beállítva, 7 mód fut (előbb le kell állítani), 8 admin jog kell, 9 nincs friss hálózati idő, 10 hibás paraméter,
  11 a Menedzser ki van kapcsolva, 12 recept + mentés kell, 13 a tábla még nincs kiolvasva.
- `clk`: az inverter órája `[kiolvasva, értelmes, összevethető, eltérés mp (+ = az inverter siet), kora mp, év, hó, nap, óra, perc, mp, friss NTP-időhöz mérve]`.
  Az utolsó elem 0, ha a vezérlő utolsó sikeres NTP-szinkronja 3 óránál régebbi: az eltérés akkor tájékoztató, és az inverter óráját nem írjuk
  (**[4.42.3+]**; előtte 2 perc volt a határ, mert az Opta órája két szinkron között ~3,5 %-ot késett). **Futó mód alatt** az óra csak akkor
  írható, ha a napon belüli eltolás legfeljebb 5 perc (a mód sávja az inverter órájához kötött; a dátum eltérése nem számít).
- `tou`: az inverter időzítő-táblája, ahogy utoljára kiolvastuk (5 percenként és minden művelet elején): `en` engedély, `s` sávkezdetek (ÓÓPP),
  `p` max. teljesítmény W, `soc` cél %, `f` jelzők (bit0 = hálózati töltés). `bl`: ugyanez a kiinduló mentésből. `gchg`: a 130-as regiszter (-1 = nincs kiolvasva).
- `job` (a futó / utolsó művelet): `k` 1 olvasás, 2 próba-írás, 3 visszaírás-próba, 4 teszt-írás, 5 óra, 6 módváltás, 7 vissza az alapra, 8 visszaállítás;
  `st` 0 nincs / 1 fut / 2 kész / 3 hiba; `auto` magától indult (lejárat, óra, időnkénti olvasás); `sh` árnyék módban futott (semmi nem ment ki);
  `skip` a lejáratkor idegen átállítás miatt nem írt; `m` a kért mód `[mód, cél %, perc, sáv kezdete, vége]`;
  `w` írás-csoportok `[kezdő regiszter, darab, eredmény, írások száma, [értékek]]` – eredmény: 0 vár, 1 megírva, 2 árnyék mód (ezt írná), 3 hiba,
  4 másodszorra megírva, 5 a válasz hibás volt, de a visszaolvasás egyezett (nem kellett újraírni); `rb` az utolsó nem egyező visszaolvasás.

**Vezérlő parancsok** (`POST`): szerkesztői jog – `inv_rd=1` (sorozatszám, óra, tábla újraolvasása), `inv_mgr=1` (az `invmgr.jsn` újraolvasása),
`inv_soc=<%>` + `inv_min=<perc>` [+ `inv_force=1`] majd `inv_mode=1|2|3` (TÖLT / TART / MERÍT; hiányzó cél / idő = az `invmgr` alapja), `inv_mode=0`
(a mód vége: az alap), `inv_clock=1` (az inverter órája a vezérlő idejére; csak friss NTP-időből, futó mód alatt nem). **Admin jog** –
`inv_ctl=0|1` (vezérlés engedélyezve; EEPROM 51 b1), `inv_shadow=0|1` (árnyék mód; b2 fordítva), `inv_trial=1` (próba-írás), `inv_normal=1`
(visszaállítás a kiinduló mentésre: csak az eltérő, csak az írható regiszterek), `inv_accept=1` (az idegen átállítás elfogadása), `inv_forget=1`
(a mód elfelejtése írás nélkül); próbához: `inv_a=<regiszter>` + `inv_v=<érték>`… majd `inv_poke=1` (a fehér listán belül), `inv_rw=<db>`
(ugyanaz az érték vissza), `inv_wmax=<1..27>` (regiszter / írás, újratöltésig). A kérés azonnal visszatér; az eredmény az `inv.json` `c.job`-jában
(elutasításnál `c.rej`). A felhős parancs legfeljebb szerkesztői jogú: a kapcsolók és a próba-írás csak helyben érhetők el.

**Eseménynapló:** `System,INV,WR` (megírt csoport), `SHADOW` (árnyék módban írná), `DONE`, `ERR`, `SWITCH`, `FOREIGN`, `ACCEPT`, `FORGET`.
**[4.42.3+]** ezek a sorok MINDIG íródnak, az eseménynapló-kapcsolótól függetlenül (mint az OTA-sorok).
**A Modbus-port más használói** (`mb_raw`, `mb_scan`, `mb_disc`) a Menedzser művelete alatt elutasítva: a nyers válaszban nincs regiszter-cím.

**Érték-út:** a bekötött mezők a panel (vagy az Opta beépített portja) `0x10 VAL_RD`-jével jönnek, másodpercenként egy körben, nem blokkolva
(`ExpRawStart` / `ExpRawPoll`), csak azok a 8-as lapok, amelyeken bekötött mező ül; mentés / művelet közben is megy (felváltva a nyers kérésekkel).
**Soros:** `?inv.` (mezők, források, mérés, mentés, vezérlés, az utolsó művelet, az időzítő-tábla).

### 10/G.1 Fájlformátum, direktívák

- Fájl `prog/N.txt`: tetszőleges sorvég (`\n` / `\r\n`), UTF-8 (azonosítók ASCII; `#name`-ben és
  stringben UTF-8 bájtok nyersen). Legfeljebb 8192 B (Opta 4096) → E39. A forrás streamelve
  fordul, nem kerül RAM-ba; a fordítás 5–20 ms, WDT + gomb-checkpoint etetéssel.
- **Direktívák** a fejlécben — az első valódi token előtt (komment és üres sor NEM zárja a fejlécet),
  a sor első nem-whitespace karaktere `#`:

| Direktíva | Jelentés |
|---|---|
| `#name <szöveg>` | név, ≤ 23 karakter (levágva), `"` és `\` → `'` (JSON-biztos), két vég trim; üres = nincs név |
| `#every <n>[ms\|s\|m\|h]` | ciklusidő; utótag nélkül **ms**; 100 ms … 24 h (86 400 000 ms); alap 1000 ms; tartományon kívül / ismeretlen utótag / hiányzó szám → E05 |
| `#enabled 0\|1` | alap 1; **a fájl az igazság** (a `progen*` csak RAM-szintű); más érték → E02 |
| `#onboot` | betöltés után az első tickben azonnal fut egyszer (`boot()` = 1), a periodikus ritmust nem tolja el |

  Ismételt direktíva: az ELSŐ érvényes, a többi komment (a szerkesztő is az elsőt írja át). `#` szó nélkül (`# megjegyzés`) = komment; ismeretlen
  `#xyz` a fejlécben → E02; a fejléc lezárása után ismert direktíva → E02, egyéb `#…` = komment;
  nem sor eleji `#` = komment a sor végéig.
- Komment: `//` a sor végéig. Utasítás-elválasztó: sorvég vagy `;` (több utasítás egy sorban
  szóközzel is elválasztható: `then off(3) return end`).

### 10/G.2 Lexika

- Kis/nagybetű-érzéketlen (minden azonosító és kulcsszó kisbetűs lesz).
- Azonosító: `[a-z_][a-z0-9_]*`, legfeljebb **15** karakter (E03).
- Szám: `digits[.digits]` — nincs exponens, nincs előjel a literálban (az unáris `-` operátor),
  nincs `.5` alak; `12abc` → E01, `1.` → E01. Int16-ba férő egész → `PUSHI` (nem foglal
  konstans-helyet); egyéb → konstans-tábla (64/program, dedupe; E36).
- String: `"…"`, ≤ 47 karakter, escape nincs, sorvég nem lehet benne (hiányzó záró idézőjel → E04,
  túl hosszú → E03). Csak megengedett helyen (ld. 10/G.6/10/G.7; máshol E06). String-tábla 256 B/program (E37).
- Kulcsszavak: `var if then elif else end and or not true false return`.
- Operátorok/írásjelek: `+ - * / %`, `== != < <= > >=`, `=`, `( ) [ ] ,`; a `!` csak `!=`-ben (E01).

### 10/G.3 Típusmodell

- Minden érték IEEE-754 **float32**. Igaz = nem nulla ÉS nem NaN; `true` = 1, `false` = 0; a logikai
  műveletek és összehasonlítások eredménye 0/1.
- **NaN = érvénytelen** (hibás/hiányzó szenzor, nincs időszinkron, rossz ID, üres tömb): terjed a
  számolásban; minden összehasonlítás NaN-nal → 0 (a `!=` → 1); `and`/`or`/`not` a NaN-t hamisnak
  veszi; `x/0`, `x%0`, `NaN%y` → NaN. `valid(x)` = véges (nem NaN/inf), `nan()` = NaN. A NaN sosem hiba.
- API-határ (a HAL kerekít): temp ×100 → /100 (°C); usens / hum / SDM ×10 → /10; `sens(id)=v` →
  `round(v·10)`; gvar int32 ↔ float; `pca`/`set` érték 0..255-re vágva és kerekítve; minden ID
  `ProgRoundI32`-vel kerekítve (fél felfelé, int32-telített).
- Egész pontosság 16,7 M-ig; `==` tört értékre kerülendő. Az él/időzítő rejtett állapota uint32 ms.
- `%`: `a − b·trunc(a/b)` (az eredmény előjele `a`-é).

### 10/G.4 Utasítások (EBNF-kivonat)

```
program   = {sep} {vardecl sep} {statement sep}        // var CSAK a program elején (utána E19)
vardecl   = 'var' decl {',' decl}
decl      = ident ['=' expr]                           // skalár, alap 0; az inicializátor az init-blokkba kerül
          | ident '[' intlit ']'                       // gyűrűpuffer 1..64 elem, össz ≤ 256 (E34); inicializátor → E18
statement = ident '=' expr                             // lokális változó (deklarálatlan → E10; tömbnév → E16)
          | 'gvar' '(' expr ')' '=' expr               // Flow-globális írása
          | 'sens' '(' expr ')' '=' expr               // virtuális usens publikálása
          | 'pca'  '(' expr ')' '=' expr               // = set(id, v)      (más olvasó '=' → E16)
          | call                                       // parancs / tömb-op / él / olvasó (eredmény eldobva)
          | 'if' expr 'then' block {'elif' expr 'then' block} ['else' block] 'end'
          | 'return'                                   // a scan vége
block     = {sep} {statement {sep}}
sep       = NEWLINE | ';'
expr      = orexpr ; orexpr = andexpr {'or' andexpr} ; andexpr = notexpr {'and' notexpr}
notexpr   = 'not' notexpr | cmpexpr
cmpexpr   = addexpr [('=='|'!='|'<'|'<='|'>'|'>=') addexpr]    // NEM láncolható (E04)
addexpr   = mulexpr {('+'|'-') mulexpr} ; mulexpr = unary {('*'|'/'|'%') unary}
unary     = '-' unary | '+' unary | primary
primary   = number | 'true' | 'false' | ident | ident '(' [args] ')' | ident '[' expr ']' | '(' expr ')'
args      = (string | expr) {',' expr}                  // string csak 1. argumentumként, ahol engedett
```

- **Inicializátor**: a `var x = kifejezés` csak az ELSŐ futásban (init-blokk) hajtódik végre — PLC
  „retain”: a változók ciklusok közt megmaradnak; reload (mentés, `prog_reload`, újraindítás)
  nullázza a tárat és újra lefuttatja; `stop()` + `progen*N*1` NEM nullázza. Az inicializátor
  bármilyen kifejezés lehet (olvasókkal is).
- `a[i] = v` nincs (E16, csak `push`). Parancs kifejezésben → E15. Tömbnév skalár helyén (vagy
  fordítva) → E18. Deklaráció beépített függvény nevével / kétszer → E17. If-mélység ≤ 8 (E38).
- `return` után az abban a ciklusban nem elért él/időzítő-hívások NEM frissülnek → az éleket a korai
  `return` elé írd. Az `and`/`or` NEM rövidzáras: mindkét oldal mindig kiértékelődik (szándékos — az
  élek így feltételen belül is minden ciklusban lépnek; a kifejezések mellékhatás-mentesek).

### 10/G.5 Operátor-precedencia (gyengétől az erősig)

`or` < `and` < `not` < összehasonlítás (`== != < <= > >=`, nem láncolható) < `+ -` < `* / %` <
unáris `- +`; zárójel. Kifejezés-mélység ≤ 16 (E32), fordításkor számolt verem-mélység ≤ 16 (E30).

### 10/G.6 Beépített függvények — teljes tábla

Jelölés: *R* olvasó (kifejezésben áll, NaN = érvénytelen), *K* kontextus (VM-belső), *M* matek,
*C* parancs (CSAK utasításként; a HAL `false` = elutasítva → `cmdDrops++`), *A* tömb, *E* él/időzítő.
`id|"név"`: ID-literál, kifejezés VAGY név-string (10/G.7). ID-literál fordításkor tartomány-ellenőrzött (E13).

| Hívás | Fajta | Vissza | Mit csinál | fw-leképezés (HAL, `_Prog.ino`) |
|---|---|---|---|---|
| `out(id\|"név")` | R | 0/1, NaN | kimenet állapota (relé 1..RQ, csoport 501..500+GQ, PCA 2001..) | `TurnedON(id)` a `FlowOutIdOk` szűrő után; rossz ID → NaN |
| `pca(id\|"név")` | R | 0..255, NaN | PCA-érték | `PCA[id-2001]` (2001..2001+PCAQ-1), egyéb → NaN |
| `remain(id\|"név")` | R | mp, 0, NaN | a kimenet futó időzítőjének hátralévő mp-e; 0 = nem fut; csoport → NaN | `relay_timerDefault − (millis−relay_timerRef)/1000` ha `relay_timerActive`; PCA: `PCA_timer*` |
| `in(n\|"név")` | R | 0/1, NaN | bemenet (kapcsoló) állapota, n 1..SQ | `buttonState[n-1] != 0` |
| `temp(idx\|"név")` | R | °C, NaN | 1Wire hőmérő eepromIndex 1..100; nyers −12600 / < −5500 / > 12500 (hibajel, billegés) → NaN | mellékhatás-mentes kereső az `_EepromIDByBusAndID/_tempsByBusAndID` táblán (×100 → /100) — NEM a `TempByEepromID` (az fantom-szenzort szúrna be) |
| `hum(ch)` | R | %, NaN | páraszenzor-csatorna 0..HUMQ−1 | `humidity[ch]/10` |
| `sens(id)` | R | érték, NaN | usens 0..SENQ; `sen_State != 1` (sosem jött / STALE) → NaN | `sen_Value[id]/10` |
| `sdm(id)` | R | érték, NaN | SDM630 mezők 201..221 (API 3. fejezet); **[4.30]** NaN, ha a forrás Modbus-eszköze kiesett (10/E.8) | `ValueOfSDM(id)/10`; `SdmLost(id)` → NaN |
| `mbdev(p, a)` **[4.30]** | R | 1 / 0 / NaN | Modbus-eszköz (panel-cím, slave 1..247): 1 = válaszol, 0 = kiesett (LOST), NaN = ismeretlen (nincs ilyen figyelt eszköz / még nem jelentkezett) | `MbDevState()` (_ModbusDev.ino) |
| `mbage(p, a)` **[4.30]** | R | s, NaN | másodperc az eszköz utolsó életjele óta (OK vagy kivétel-válasz) | `MbDevAgeS()` |
| `gvar(n)` | R | egész, NaN | Flow-globális változó n 1..32 | `FlowVarGet(n)` (új publikus olvasó) |
| `hour()` `minute()` `second()` | R | 0..23 / 0..59 | TimeLib; nincs időszinkron (`year()==1970`) → NaN | |
| `dow()` | R | 1..7 | a hét napja, **1 = hétfő … 7 = vasárnap** | `(weekday()+5)%7+1` |
| `tod()` | R | 0..1439 | napon belüli perc (`hour*60+minute`) | |
| `sunrise()` `sunset()` | R | perc, NaN | napkelte/napnyugta perc-of-day, napi cache | `sm.sunRise()/sunSet()` (saját cache, a Flow-étól független) |
| `timesync()` | R | 0/1 | van-e érvényes idő | `year()!=1970` |
| `slot()` | R | n | aktuális slot | `actualSlot` |
| `uptime()` | K | mp | `millis()/1000` | VM-belső |
| `dt()` | K | mp | az előző futás óta eltelt valós idő; első futásban `#every` | VM-belső |
| `runs()` | K | n | eddigi futások száma (a jelenlegi előtt) | VM-belső |
| `boot()` | K | 0/1 | 1 az `#onboot` futásban | VM-belső |
| `abs(x)` | M | | abszolút érték | |
| `min(a,b)` / `max(a,b)` | M | | kisebb / nagyobb; bármelyik NaN → NaN. **Egy argumentummal, tömbnévvel** = tömb-op (A) | |
| `clamp(x,lo,hi)` | M | | `lo..hi` közé szorít; bármelyik NaN → NaN | |
| `round(x)` / `trunc(x)` | M | | kerekítés (fél felfelé) / egészrész; NaN/inf változatlan | |
| `valid(x)` | M | 0/1 | véges-e | |
| `nan()` | M | NaN | az érvénytelen érték | |
| `on(id\|"név")` | C | — | kimenet BE | `IoCmdTurnOn(id)` |
| `off(id\|"név")` | C | — | kimenet KI | `IoCmdTurnOff(id,false)` |
| `toggle(id\|"név")` | C | — | átváltás | relé `IoCmdRelayToggle`; csoport `IoCmdGroupEvent(id,2)`; egyéb: `TurnedON(id)` ? `IoCmdTurnOff` : `IoCmdTurnOn` |
| `set(id\|"név", v)` / `pca(id) = v` | C | — | PCA: érték; relé/csoport: igaz → BE, hamis → KI | PCA 2001..: `IoCmdPcaSet(id, clamp(round v,0,255))`; relé 1..RQ: `IoCmdRelayOn/Off`; csoport 501..: `IoCmdGroupEvent(id,1/0)`; FET 101..113 (`FETPWM`): `IoCmdFetSet` |
| ↳ mind a 4 kimenet-parancs | | | `ProgOutIdOk` (= `FlowOutIdOk`) hamis → elutasítva, trace `PT_REFUSED a=1`; **`IoQueryThermoActivator(id) != 0` (aktivátoros kimenet) → elutasítva, `a=2`** — a termosztát az úr; siker: trace `PT_CMD` (a = fn, val = id) | |
| `gvar(n) = v` | C | — | Flow-globális írása; n 1..32 különben elutasítva | `FlowVarSetCmd(n, round v)` — a Flow var-triggerei AZONNAL kiértékelődnek (a két motor összeérése); trace `PT_GVAR` (a=n, val) |
| `sens(id) = v` | C | — | **virtuális uSensor**: UI/Flow/MQTT/log úgy látja, mint egy valódi usens-t | `SenSetValue(id, round(v·10))`; `v` NaN → no-op (igaz; a usens failsafe-je viszi STALE-re); id kívül vagy `!sen_Enabled[id]` → elutasítva |
| `loadslot(n\|"név")` | C | — | slot (jelenet) betöltése; n 0..99 és `slotExist[n]` különben elutasítva (`a=4`); **programonként 10 s gap** (PROG_LOADSLOT_GAP_MS; közben elutasítva `a=3`, `logDrops++`) | `load=255; loadSlot=n` → `LoadChecker` (PhaseMark 16) UGYANABBAN a körben; trace `PT_SLOT` (val=n); S_INF; evlog `Prog,<id>,loadslot,<n>` |
| `log("szöveg"[, x])` / `log(x)` / `log()` | C | — | naplósor; szöveg ≤ 47 kar.; **programonként 1 s gap** (csendben eldobva, `logDrops++`) | S_INF `[prog] <id> log: <szöveg> <round x>`; evlog `Prog,<id>,log,<szöveg>[,<round x>]` (`,` / sorvég → `;`); trace `PT_LOG` (a = van-e x, val = round x) |
| `msg()` | C | — | navbar-értesítés; 1 s gap (csendben) | `message = MESSAGE_PROGNOTIFY` (**M67**); trace `PT_CMD` (a=48) |
| `hook(slot[, v])` | C | — | Flow-webhook elsütése, slot 1..WEBHOOK_MAX (8) különben elutasítva; `$val` = round v (alap 0) | `WebhookFire(slot, val, 0, 3)` — **reason 3 = prog** (új); aszinkron, a `WebhookLoop` küldi |
| `stop()` | C | — | a program leállítja magát: a scan itt véget ér, állapot KI (nem HIBA) | `OP_STOP` → `PSF_EN` törlése, `PS_OFF`, trace `PT_EN` (a=1, val=0); vissza: `progen*N*1` / reload / UI Engedélyezés |
| `push(a, x)` | A | — | új minta a gyűrűbe (tele → a legrégebbi kiesik) | `OP_APUSH` |
| `avg(a)` `sum(a)` `min(a)` `max(a)` | A | érték, NaN | a NaN-mintákat kihagyja; nincs érvényes minta → NaN | `OP_AOP` |
| `count(a)` / `full(a)` | A | n / 0/1 | betett minták száma / tele van-e | `OP_AOP` |
| `clear(a)` | A | — | kiürítés | `OP_ACLR` |
| `a[i]` | A | érték, NaN | `a[0]` = legutóbbi, `a[1]` = előtte…; `i ≥ count`, `i < 0` vagy NaN → NaN | `OP_LDA` |
| `rising(x)` `falling(x)` `changed(x)` | E | 0/1 | él az előző ciklus értékéhez képest ugyanazon a hívási helyen; az első ciklusban nincs él | rejtett cella / hívási hely (`PROG_HIDDEN_MAX` 48 → E35) |
| `ton(x, s)` | E | 0/1 | igaz, ha `x` ≥ `s` mp-e **folyamatosan** igaz (bekapcsolás-késleltetés); `x` hamis → nulláz | uint32 ms időbélyeg a cellában |
| `tof(x, s)` | E | 0/1 | `x` igaz → 1; `x` elengedése után az első hamis ciklustól `s` mp-ig még 1 (kikapcsolás-késleltetés); `s ≤ 0`/NaN → nincs tartás | |

Él/időzítő és tömb-függvény **utasításként is állhat** (eredmény eldobva) — így a cella/puffer akkor is
lép, ha az értéket nem használod. Parancs-árvíz: egy futásban legfeljebb `PROG_CMD_MAX_PER_RUN` = 16
parancs; a továbbiak eldobva (`cmdDrops++`, R07, nem fatális). Argumentumszám hiba → E14.

### 10/G.7 Név-feloldás (string az ID helyén)

**Fordításkor**, a HAL `resolve(kind, name)` horgán — az ID konstansként kerül a bytekódba, a string
nem marad meg (a futás nem olvas fájlt). A leírófájlok `<N>név</N>` formátumúak (`DspDescRead`-minta,
heap nélkül; összevetés kisbetű-érzéketlen ASCII-val, két végén trim; UTF-8 bájtok nyersen). Csak
az adott függvény **első** argumentuma lehet string.

| Fajta | Függvények | Fájl(ok), tartomány, eltolás |
|---|---|---|
| OUT | `out pca remain on off toggle set` | `r_desc.xml` (1..RQ) → `g_desc.xml` (1..GQ, +500) → `p_desc.xml` (1..PCAQ, +2000) — az első találat nyer |
| SLOT | `loadslot` | `slo_desc.xml` (0..99) + `slotExist[]` (nem létező slot = nem található) |
| TEMP | `temp` | `t_desc.xml` (1..100, eepromIndex) |
| IN | `in` | `s_desc.xml` (1..SQ) |

Nem található név → **E12** `nev nem oldhato fel: <név>` (a program HIBA, amíg a leíró vagy a forrás
nem változik → reload; átnevezés után reload kell). `sens("név")` az univerzális szenzor nevét oldja fel (`u_desc.xml`, 0..SENQ; a Sensors oldalon adott név). Egyéb string-helyek
(`hum`, `sdm`, `gvar`, `hook`, aritmetika) → E06.

ID-literál fordításkori ellenőrzése (E13; csak ha az első argumentum puszta szám-literál, kifejezés
nem): OUT → `FlowOutIdOk` (relé 1..RQ, csoport 501..500+GQ, PCA 2001..2000+PCAQ, FET 101..113 ha van);
SLOT 0..99 (a létezést futásidő ellenőrzi); TEMP 1..100; IN 1..SQ; SENS 0..SENQ; negatív/tört literál
→ E13. Változóból/kifejezésből jövő ID-t a HAL futásidőben ellenőrzi: olvasó → NaN, parancs →
elutasítva (`PT_REFUSED a=1`, `cmdDrops++`).

### 10/G.8 Hibakódok — teljes lista

**Fordítási hibák** → a program `PS_ERR` (3), a régi bytekód NEM marad (a fájl és a futó kód nem
térhet el); `err` = `"<sor>:<oszlop> E<xx> <szöveg>[: <részlet>]"` (≤ 63 kar., ASCII), pl.
`12:5 E10 ismeretlen nev (var kell): foo`. Szövegek = `ProgErrName()`:

| Kód | Szöveg | Mikor |
|---|---|---|
| E01 | `ismeretlen karakter` | tiltott jel, `!` nem `!=`-ben, `12abc`, `1.` |
| E02 | `direktiva csak a fejlecben / ismeretlen direktiva` | `#name/#every/#enabled/#onboot` az első utasítás után; ismeretlen `#xyz` a fejlécben; `#enabled` nem 0/1 |
| E03 | `tul hosszu nev vagy szam` | azonosító > 15 kar., string > 47 kar., túl nagy egész |
| E04 | `vart` + részlet | hiányzó `then`/`end`/`(`/`)`/`]`/`=`/`nev`/`utasitas`; láncolt összehasonlítás (`and/or (lancolt osszehasonlitas nincs)`); záratlan string; `elif/else/end` if nélkül |
| E05 | `#every 100ms..24h (ms/s/m/h)` | tartomány / utótag / szám hiányzik |
| E06 | `string csak nev- vagy log-parameterkent` | string rossz helyen |
| E10 | `ismeretlen nev (var kell)` | deklarálatlan azonosító |
| E11 | `ismeretlen fuggveny` | nincs ilyen beépített |
| E12 | `nev nem oldhato fel` | név-string nem található a leíróban / slot nem létezik / `sens("…")` |
| E13 | `ID tartomanyon kivul` | ID-literál a fajta tartományán kívül, negatív vagy tört |
| E14 | `rossz argumentumszam` | |
| E15 | `parancs kifejezesben` | pl. `x = on(3)` |
| E16 | `nem ertekadhato` | `arr[i] = …`, `temp(1) = …`, függvénynév bal oldalon |
| E17 | `foglalt nev` | kettős deklaráció, beépített függvény neve |
| E18 | `tomb/skalar keveres` | tömbnév skalár helyén, skalár tömb-függvényben, tömb inicializátor |
| E19 | `var csak a program elejen` | `var` az első nem-var utasítás után |
| E30 | `tul osszetett kifejezes (verem)` | fordításkori verem-mélység > 16 |
| E31 | `a program tul hosszu (kod)` | > 768 utasítás (Opta 384) |
| E32 | `tul mely kifejezes` | kifejezés-mélység > 16 |
| E33 | `tul sok valtozo` | > 48 (Opta 32) |
| E34 | `tomb-meret (1..64, osszesen 256)` | méret nem egész / 0 / > 64 / > 8 tömb / össz > 256 (Opta 32/4/96) |
| E35 | `tul sok el/idozito` | > 48 él/ton/tof hívási hely (Opta 24) |
| E36 | `tul sok konstans` | > 64 nem-int16 konstans (Opta 32) |
| E37 | `tul sok szoveg` | string-tábla > 256 B (Opta 128) |
| E38 | `tul mely if` | > 8 szint |
| E39 | `a forras tul hosszu` | > 8192 B (Opta 4096) |
| E99 | `a fajl nem nyithato` | héj-oldali: `SD.open` sikertelen |

**Futásidejű** (fatális → `PS_ERR` azonnal, `err` = `"R<xx> futasideju hiba pc=<n>"` ill.
`"R02 ido-sapka <us> us (3-szor)"`; trace `PT_RERR` (a = Rxx, val = pc)):

| Kód | Jelentés |
|---|---|
| R01 | utasítás-sapka: > 2000 VM-utasítás egy futásban (`PROG_INSTR_CAP`; ciklus nélkül gyakorlatilag elérhetetlen) |
| R02 | kemény idő-sapka: egy futás > 2000 µs (`PROG_RUN_HARD_US`) **3× egymás után** (`PROG_OVERRUN_LIMIT`); minden egyes túllépés `ovr++` + trace `PT_OVER` (val = µs) |
| R03 | verem-sérülés (belső) |
| R04 | ismeretlen opcode / érvénytelen image (belső) |
| R05 | ugrás kódon kívül (belső) |
| R06 | *nem fatális számláló*: HAL-parancs elutasítva (`cmdDrops`, trace `PT_REFUSED`: a = 1 rossz ID / 2 aktivátoros kimenet / 3 gap (loadslot) / 4 slot nincs; val = ID) |
| R07 | *nem fatális számláló*: parancs-árvíz (> 16 parancs/futás, `cmdDrops`) |

Puha büdzsé: futás > 200 µs (`PROG_TICK_BUDGET_US`) → `ovr++` (csak számláló). Hiba-értesítés: **M66**
navbar egyszer állapot-átmenetenként (`PGF_NOTIFIED`), S_ERR `[prog] prog/N.txt: <err>`, evlog
`Prog,<id>,err,<err>`; fordítási hibánál trace `PT_CERR` (a = sor ≤ 255, val = oszlop). A `PS_ERR`
program nem ütemeződik és kézzel sem futtatható — javítás + reload (`prog_reload=N`) kell.

### 10/G.9 Ütemezés

- Betöltéskor `nextRun = now + every`; esedékes, ha `(int32)(now − nextRun) ≥ 0`; **`#onboot`**: az
  első tickben azonnal (`boot()` = 1), a ritmust nem tolja. Egy loop-körben legfeljebb EGY program
  fut (round-robin kurzor), vagy EGY betöltés (a reload-maszk bitjei programonként, egy/kör).
- Futás után `nextRun += every` (drift-mentes); ha a lemaradás > every → `nextRun = now + every`,
  `lag++` (**kihagyás, nem burst**). `dt()` a valós eltelt időt adja. A kiadott parancsokat a 16-os
  (LoadChecker) és 17-es (OutputRefresh) fázis ugyanabban a körben hajtja végre.
- Kézi futtatás (`prog_run` / `!progrun*`): a következő körben egy teljes scan, **tiltott programon
  is**, ha a fordítása jó (HIBA programon nem); a ritmust nem változtatja; trace `PT_MAN` (val = µs).
- Engedélyezés (`progen*N*1`): `nextRun = now + every`, állapot RUN; tiltás: RUNNOW/BOOT is törlődik,
  állapot KI; trace `PT_EN` (a = 0, val = 0/1). `stop()`: KI (trace `PT_EN` a = 1). A RAM-szintű
  engedélyezés újraindításkor a fájl `#enabled` sorára áll vissza.
- Állapotok (`st`): **0** üres (nincs fájl) · **1** kikapcsolva (`#enabled 0`, `progen*0`, `stop()`) ·
  **2** fut · **3** HIBA. Flow és Program ugyanarra a kimenetre egy körben: az utolsó író nyer (a
  Program a Flow után fut).

### 10/G.10 Példaprogramok (bench_prog/progs/1..6.txt)

```
#name Ping-őr
#every 500ms
// A szerver 5 s-onként on("ping")-et küld; a "ping" relén 5 s-os időzítő van.
// TÉNY (_switch_events.ino:729): a TurnOnRelay BEkapcsolt relén NEM indítja újra az
// időzítőt -> a relé a pingek ellenére ki-be billeghet (5 s BE / akár ~5 s KI).
// Ezért nem a nyers állapotot, hanem a "12 s folyamatos csend"-et figyeljük.
var lost
lost = ton(not out("ping"), 12)        // igaz, ha 12 s-e folyamatosan nincs ping
if rising(lost) then                   // CSAK az átmenet pillanatában -> egyszer
  loadslot("Safemode")
  log("ping elveszett - Safemode")
end
if falling(lost) then log("ping visszatert") end   // újraélesedett
```

```
#name Átlag-összevetés
#every 5s
var a[10], b[10]
push(a, temp(12))                      // 1Wire eepromIndex 12 (°C; hibánál NaN kerül be)
push(b, temp(13))
if full(a) and full(b) and avg(a) > avg(b) then   // avg a NaN-okat kihagyja
  on(5)
else
  off(5)
end
```

```
#name Fűtés nappali
#every 2s
var want = 21.5                        // betöltéskor inicializált célérték
var t
t = temp(7)
if not valid(t) then off(3) return end          // szenzorhiba: fűtés le
if t < want - 0.3 then on(3)
elif t > want + 0.3 then off(3)
end
```

```
#name Előremenő-visszatérő delta
#every 10s
var d
d = temp(21) - temp(22)
sens(40) = d                           // usens 40 (x10-re kerekítve): UI/Flow/MQTT látja; NaN = nincs injektálás
if valid(d) and d > 15 then on(9) elif valid(d) and d < 8 then off(9) end
```

```
#name Éjszakai mozgásfény
#every 200ms
var night
night = tod() >= 22*60 or tod() < 6*60          // nincs időszinkron -> NaN -> hamis
if night and rising(in(17)) then on(12) end     // mozgás-él: BE
if ton(not in(17), 180) then off(12) end        // 3 perc nyugalom: KI (idempotens)
```

```
#name Kapu-számláló
#every 100ms
var n
if rising(in(5)) then n = n + 1 end
if rising(hour() == 0) then n = 0 end           // éjfélkor egyszer nulláz
gvar(7) = n                                     // Flow var-trigger azonnal látja
if n >= 100 then msg() n = 0 end
```

### 10/G.11 HTTP-felület

| Kérés / paraméter | Jog | Hatás |
|---|---|---|
| `PUT /prog/<N>.txt` (törzs = forrás) | editor | a program-fájl írása (fileput, QSPI-gyökér). **A fw a fájlt soha nem írja**, csak ez a PUT. Nem atomikus (előbb töröl) → az UI csak `200 OK` után küld reload-ot |
| `GET /~q/prog/<N>.txt` | editor/admin (user-jog 2 → 403) | a forrás letöltése `text/plain` |
| `GET /prog` | editor/admin | oldal-keret (a törzset `js/prog.js` írja); JS-változók: `prog_max, prog_srcmax, prog_everymin, prog_codemax, prog_localsmax, prog_arrmax, prog_arrcap, prog_rq, prog_gq, prog_pcaq, prog_sq, prog_senq, prog_gvars, prog_fet`, `relay/group/PCA/switch/slot/thermo_description[]`, `prog_slots[]` (létező slotok), `prog_thermo[]` (jelenlévő 1Wire eepromIndexek) |
| `prog_reload=<N\|0>` | editor | `prog/N.txt` újratöltése + újrafordítása a tickben (egy program/kör); `0` = mind; a lokális tár nullázódik |
| `prog_run=<N>` | editor | kézi egyszeri futtatás (tiltott programon is; HIBA/üres → nem) |
| `progen*<N>*<0\|1>` | editor | RAM-szintű engedélyezés/tiltás (fájlt nem ír; `1` hibás programon → „eloszor reload”) |
| `fm_del?vol=q&f=/prog/<N>.txt` majd `prog_reload=<N>` | editor | törlés a meglévő FM-végponttal → a hely üres (`st` 0) |
| `flow_var*<id>=<érték>` | editor | a Flow-globálisok kézi írása (a Script oldal is ezt használja; 4.10.0-ban javított ág) |

**`GET /prog.json[?since=<tseq>]`** *(editor/admin; `viewers` ≤ 4 / `pollhz` a flowtrace-mintára)*:

```
{ "up":<üzemidő s>, "max":16, "srcmax":8192, "everymin":100, "tickmax":<µs>, "runmax":<µs>,
  "err":<hiba-értesítések száma>, "reload":<0|1 függő újratöltés>,
  "progs":[ {"id":1,"st":0},                              // üres hely: csak id + st
            {"id":2,"st":2,"en":1,"name":"Ping-őr","every":500,"boot":0,
             "runs":1234,"last":<mp az utolsó futás óta; -1 = még nem>,"us":<utolsó futás µs>,
             "max":<max µs>,"ovr":<büdzsé-túllépések>,"drops":<eldobott/elutasított parancs>,
             "lag":<kihagyott periódus>,"code":<utasítás-szám>,
             "el":<hiba-sor>,"ec":<hiba-oszlop>,"err":"<hibaszöveg>",
             "ln":["lost"],"lv":[0],                       // lokális nevek + értékek (NaN → null)
             "an":["a","b"],"av":[[10,10,21.37],[3,10,null]] }, … ],   // tömbök: [count, cap, utolsó]
  "n":<nem üres programok>, "gvars":[32 egész],
  "tseq":<trace-számláló>, "trace":[[<koraMs>,<progId>,<ev>,<a>,<val>], …],
  "viewers":1, "pollhz":1 }
```

`st`: 0 üres / 1 kikapcsolva / 2 fut / 3 HIBA. Trace `ev` (`ProgTraceEv`, `prog_defs.h`): **1** betöltve
(val = kódméret) · **2** fordítási hiba (a = sor, val = oszlop) · **3** parancs (a = fn-id: 40 on, 41 off,
42 toggle, 43 set, 48 msg, 49 hook; val = cél-ID) · **4** log (a = van-e érték, val) · **5** futásidejű
hiba (a = Rxx, val = pc) · **6** idő-sapka túllépés (val = µs) · **7** engedélyezés (val 0/1; a = 1 ha
`stop()`) · **8** kézi futtatás (val = µs) · **9** slot betöltve (val = N) · **10** gvar írás (a = n, val)
· **11** elutasítva (a: 1 rossz ID / 2 aktivátoros kimenet / 3 gap-árvíz / 4 slot nincs; val = ID).
A ring 128 bejegyzés; `?since=` = csak az annál újabbak. Számok: NaN/inf → `null`, egész → egész,
tört → 2 tizedes.

### 10/G.12 Soros parancsok

`?prog.` — státusz-dump: `init/max/slot-méret/tickMax/runMax/err/trace/reloadMask`, majd programonként
`[id] "név" st=RUN|OFF|ERR every runs last max ovr drops=<cmd>/<log> code loc arr edge [lag]`,
hibaszöveg, és a lokális változók `név=érték` soronként. `!progreload*<id|0=mind>.`,
`!progrun*<id>.`, `!progen*<id>*<0|1>.`. S_INF/S_ERR sorok `[prog] …` prefixszel (`log` szint).

### 10/G.13 Perzisztencia, biztonság, szabályok

- A fw a `prog/` fájlokat **soha nem írja**; az UI engedélyező kapcsolója a `#enabled` sort írja át a
  szövegben → PUT → reload. Hiányzó fájl = üres hely (nem hiba). Csonka/hibás fájl → HIBA + M66, a
  többi program fut. A `prog/` mappát a ColdInit hozza létre (`SD.mkdir`).
- A nyelvben nincs fájl-, EEPROM- vagy beállítás-írás, nincs hálózati kérés (a `hook` a Flow
  webhook-céljain át megy), nincs `Serial`; a VM-ből `_requestString_event` tilos. Olvasók
  mellékhatás-mentesek.
- Aktivátoros (termosztát-vezérelt) kimenetre a parancs elutasítva (precedens: a Link sem alkalmaz
  távoli állapotot ilyen kimenetre). Minden parancs a proxy-rétegen (védelem/csatoló/időzítő).
- A `prog/N.txt` statikus úton minden hitelesített usernek kiszolgálódik → **a forrásban titok nincs**;
  a `/~q/prog/` út user-jog 2-nek 403.
- Reserved-String: a pool egyszeri SDRAM-foglalás (`MqttTlsSdramAlloc`, GIGA ≈ 104 KB: 16 ×
  `ProgSlot` + 128 trace), a loop alatt nulla heap; Optán belső heap (init-körű), felezett sapkák.
- Sapkák (`prog_lang.h` / `prog_defs.h`, genconfigból felülírhatók): `PROG_MAX` 16/8, `PROG_SRC_MAX`
  8192/4096, `PROG_CODE_MAX` 768/384, `PROG_CONST_MAX` 64/32, `PROG_STR_MAX` 256/128,
  `PROG_LOCALS_MAX` 48/32, `PROG_ARRAYS_MAX` 8/4, `PROG_ARR_ELEMS_MAX` 256/96, `PROG_ARR_CAP_MAX` 64/32,
  `PROG_HIDDEN_MAX` 48/24, `PROG_STACK_MAX` 16, `PROG_IF_DEPTH_MAX` 8, `PROG_EXPR_DEPTH_MAX` 16,
  `PROG_EVERY_MIN/DEF/MAX_MS` 100/1000/86 400 000, `PROG_INSTR_CAP` 2000, `PROG_CMD_MAX_PER_RUN` 16,
  `PROG_TICK_BUDGET_US` 200, `PROG_RUN_HARD_US` 2000, `PROG_OVERRUN_LIMIT` 3, `PROG_LOG_GAP_MS` 1000,
  `PROG_LOADSLOT_GAP_MS` 10 000, `PROG_MSG_GAP_MS` 1000, `PROG_TRACE_N` 128.
- Eseménynapló-sorok: `Prog,<id>,log,<szöveg>[,<érték>]`, `Prog,<id>,loadslot,<n>`, `Prog,<id>,err,<hibaszöveg>`.
  Navbar: **M66** program hibára leállt, **M67** program-értesítés (`msg()`).

## 11. Kliens-receptek

**Állapot-poll (ajánlott minta):**

```
induláskor: GET /info.json            → képességek, verzió
            GET /d_sens_out.json      → nevek + teljes állapot
utána:      GET /sens_out.json        1-2 másodpercenként
```

**curl-példák:**

```bash
# 5. relé bekapcsolása
curl -u user:pass 'http://192.168.1.50/command:r_ON=5'

# dimmer 50%-ra
curl -u user:pass 'http://192.168.1.50/command:PCA*2001=128'

# hőmérséklet beküldése a 3. univerzális szenzorba (21.5 fok)
curl -u user:pass 'http://192.168.1.50/command:usens*3=215'

# állapot lekérdezése
curl -u user:pass 'http://192.168.1.50/sens_out.json'
```

**Böngészős kliens (fetch):**

```js
const base = 'http://192.168.1.50';
const hdr  = {Authorization: 'Basic ' + btoa('user:pass')};
const st   = await (await fetch(base + '/sens_out.json', {headers: hdr})).json();
await fetch(base + '/command:r_INV=5', {headers: hdr});   // válasz HTML, nem kell parse-olni
```

A vezérlő saját, már belépett lapjáról (pl. egy böngészőt kezelő AI-asszisztens) az `Authorization` fejléc
elhagyható: a böngésző a megjegyzett belépést a lap saját címére küldött kérésekhez is hozzáteszi
(`await fetch('/sens_out.json')`).

## 12. Buktatók (fontos!)

1. **Fixpont:** a hőmérők `temp` mezője ×100 (21,5 °C = `2150`), a küszöbök, a pára és az univerzális szenzor ×10
   (21,5 °C = `215`); a PCA-szint viszont 0–255 nyers érték.
2. **Kulcsok hiányozhatnak** a JSON-ból (jog-szűrés) — iterálj a kapott kulcsokon,
   ne fix indexeken.
3. **Egy kérés egyszerre**, poll ≥ 1 s — a vezérlő socketjei végesek (kapcsolat-újrahasználat 4.42.13-tól: 2.3, 7. pont).
4. A `command:` válasza HTML nyugta, **nem** tartalmazza az új állapotot — poll-ból olvasd vissza.
5. Csoport-ID: a parancsok 1–20-at és 501–520-at is elfogadnak; a JSON mindig 501+-t ad vissza.
6. A billenő (toggle) konfig-parancsok (`relaysInvert=<id>`, az MQTT-kapcsolók `mq_en` /
   `mq_ha` / `mq_sub` / `mq_cmd` stb.) **invertálnak**, nem beállítanak — a küldött érték
   (`=1` / `=0`) közömbös; előbb olvasd ki az aktuális állapotot.
7. A 3.12.2 (Due) firmware-ből a **[4.x]** jelű funkciók hiányoznak (Network-parancsok,
   Shelly, usensor, Link, a 4.x OTA-csomag, naplószintek stb.; a Due saját OTA-útja: 6.) — a dokumentum eleji
   verzió-jelölés szerint, futásidőben a `version` mezőből (`info.json`) dönts.
8. A webhook kivételével **minden** végpont auth-ot kér; 401 esetén a hitelesítést javítsd,
   ne ismételgesd a kérést.

## 13. Beállítás-varázsló — parancs-leképezés **[3.12+]**

A webes felület varázslója (`js/wiz.js` + `js/wizflow.js`) nem használ saját végpontot:
a fejezetek válaszaiból ugyanazokat a konfig-parancsokat állítja elő, amiket a beállító
oldalak. Két dolgot érdemes tudni róla, ha hasonló automatizálást írsz:

- **Írás POST-tal.** A varázsló `POST /info.json` törzsében küldi a `&`-fűzött parancsokat,
  nem `GET /command:`-mel. Oka: a GET-út **nem URL-dekódol**, ezért ott az ékezetes vagy
  szóközös név elromlana. A POST-törzs dekódolódik (`+` → szóköz, `%xx` → bájt). A
  hosszkorlát (4. fejezet eleje) 4.x-en 1023, Due-n 255 bájt; a varázsló a `&`-határokon
  4.x-en 900, Due-n 240 bájtos csomagokra bont (a 2026-11-23 előtti varázsló Due-n is 900-zal
  dolgozott — ott a csomagok vége 3.12.45-ig csendben elveszett, **[3.12.46+]** 413-at kap).
- **Toggle-fegyelem.** A billenő parancsokat csak akkor küldi ki, ha a kívánt érték eltér a
  jelenlegitől — különben két azonos parancs kioltaná egymást (ld. 12. fejezet 6. pontja).

| Fejezet | Előállított parancsok |
|---|---|
| Alapbeállítások | `MYIOname=<név>`, `tz=<óra>`, `latitude=<fok>`, `longitude=<fok>` |
| Szenzorok | `t_descr*<eeprom-id>=<név>`, `h_descr*<i>=<név>` |
| Kimenetek | `r_descr*<i>` / `p_descr*<i>`, `relaysJustOn=<i>` / `PCAJustOn=<i>` (billenő), `r_timer*<i>` / `PCA_timer*<i>` |
| Védelem | `relayProtection*<p>*0`, `relayProtection*<p>*1`, `protectionPriority=<p>` (billenő, **0-alapú**) |
| Csatoló | `relayJoiner*<p>*0`, `relayJoiner*<p>*1`, `joinerJustON=<p>` (billenő, 0-alapú) |
| Csoportok | `g_descr*<g+1>=<név>`, `relay_group*<g>*<hely>=<cél-ID>` (**a leíró 1-, a tagok 0-alapúak**) |
| Bemenetek | `s_descr*<i>=<név>`, `switchEnabled=<i>` (billenő), `hitEvent*<i>=<cél-ID>`, `switchNC=<i>` (billenő) |
| Logikák | `thermoActivator*<i>` / `PCA_thermoActivator*<i>`, `min_temp_ON*<i>` / `PCA_temp_MIN*<i>`, `max_temp_OFF*<i>` / `PCA_temp_MAX*<i>` |
| Mentés | `slo_descr*<slot>=<név>`, `sav_all=<slot>` |

**Bemenet-felismerés (tanuló mód).** A varázsló a `sens_IO.json` `inputs` szekcióját
pollozza 2 mp-enként, és az állapot-váltásból (0→1) ismeri fel a megnyomott bemenetet.
Mivel ez **állapot és nem esemény** (ld. 5.1), a rövid gombnyomás elveszhet — ezért a
felület azt kéri, hogy a felhasználó tartsa nyomva a kapcsolót. Ha a válasz nem tartalmaz
`inputs` szekciót (régebbi firmware), a varázsló a `reqSwitches.js` `lastSwitch` értékére
vált — az esemény-jellegű, tehát a rövid nyomást is elkapja, de csak egyet mutat.

> **A képességet próbából állapítja meg, nem verziószámból** — mert az `inputs` szekció
> jogosultság-szűrés miatt is hiányozhat, nem csak régi firmware-en.
>
> *Történet:* a `VersionCheck` (`js/func.js`) korábban a `substring(2)` utáni
> `parseFloat`-tal hasonlított, ami a harmadik tagot tizedesjegyként olvasta
> (`"3.12.10"` → `12.1`), így minden ≥10-es harmadik tagnál tévedett — a **3.12.10-es
> firmware megbukott a `3.12.9` minimumon** (eltűnt a Smart Grid menüpont), a **4.3.2
> viszont átment a `4.3.12`-n**, és a 4.3.9–4.3.11 verziókon kikapcsolva maradt a
> napkelte-eltolás (`4.3.8` kapu). **2026-07-25-én javítva:** tagonkénti, szemantikus
> összehasonlítás (`VersionParts`), a „magasabb főverzió minden korábbi minimumot
> teljesít" szabály megtartásával. Őrzők: `vertest.js` (500 pár) és `wiztest.js` 9. blokkja.

**Index-alapok (gyakori hibaforrás):** a relé/bemenet-billentők 1-alapúak
(`relaysJustOn=3` = 3. relé), a `protectionPriority` / `joinerJustON` / `relay_group`
viszont 0-alapú. A PCA billenőjének neve **aláhúzás nélküli** (`PCAJustOn`), a küszöbei
pedig `PCA_temp_MIN` / `PCA_temp_MAX` — nem `PCA_min_temp_ON`.

### Virtuális feltétel-kimenet (a „ha…akkor” mintája)

A 4.4-től a feltételes logika elsődleges eszköze a **Flow szabálymotor** (10/D. szakasz);
a 3.x-en, illetve ahol egy kimenet-állapotra más beállításnak kell hivatkoznia, továbbra is
él ez a minta: egy **fizikailag be nem kötött logikai kimenet** adja a „ha…akkor”-t —
szenzor kapcsolja, más beállítások pedig hivatkoznak rá.

```
# "Nappal van" jelző a 7. relén
thermoActivator*7=255      # 255 = Nap
min_temp_ON*7=1            # 1 = napkeltekor BE
max_temp_OFF*7=2           # 2 = napnyugtakor KI
r_descr*7=Nappal%20van

# tiltás belőle: a jelző az ELSŐ (nyertes) tag, prioritással
relayProtection*1*0=7      # jelző
relayProtection*1*1=1      # a tiltott kimenet
protectionPriority=1       # a pár indexe (0-alapú), billenő
```

A `r_delay*<i>` **negatív** értéke a nap-eseményt előre hozza (`-1800` = fél órával a
napkelte/napnyugta előtt) — ez a felületen sehol nem szerepel, csak itt.

**Korlát:** a védelem *utólag* kapcsol le (a `RelayProtection()` a főciklusban fut), tehát a
tiltott kimenet az első kísérletnél egy pillanatra bekapcsolhat; a türelmi idő
(`protCooldown`, alap 10 s) alatt a további kísérletek már el sem indulnak.

## Bővítő failsafe / standalone / elérhetőség [4.6]

Terv: `EXPANDER_FAILSAFE_PLAN.md`. Busz-protokoll (`expbus_proto.h`, `expbus_prog.h`):

- **0x05 ID kiterjesztés** (a 20 B-os alap után, additív): `fs_state` (0 WAIT / 1 LINKED / 2 FAILSAFE), `fs_mode`,
  `fs_count`, `rst_flags` (b0 IWDG, b1 PIN, b2 SW, b3 POR), `iwdg_count`, `cfg_crc` u16, `rules_crc` u16,
  `out_bitmap` u16, `out_img[16]` (a PCA-ra írt FIZIKAI értékek). Az M4 relinkkor kéri, a képet átveszi az árnyékba.
- **0x04 CFG** TLV `[key][len][val…]…` → `[st]`; `[0xFF]` = GET (teljes lista). Kulcsok: 0x01 fs_mode u8, 0x02 fs_timeout u16 ms,
  0x03 master u8, 0x04 preset u8[16], 0x05 debounce u8, 0x06 in_invert u16, 0x07 in_press_ms u16, 0x08 txinv u8,
  0x09 out_invert u16, 0x0A rules_linked u8, 0x0B thermo_stale u8, 0x0C thermo_stale_per u16 s, 0x0D prog_locked u8,
  0x7E test_hang (IWDG-bench), 0x7F preset_capture. RAM-ba ír, `0x0C SAVE` véglegesít (cfgstore rec 1).
- **0x08 BIND** `WR [1][start][count≤6][count×8B]`, `RD [2][start][count]`, `CLR [3]`, `CRC [4]` → `[4][crc u16][rows]`.
  Sor: `{type,src,dst,mode,p1 i16,p2 i16}`; típusok 1 INPUT (mode = trigger<<4 | akció), 2 THERMO, 3 PROTECT, 4 JOINER, 5 GROUP.
- Státuszbit `EXPBUS_ST_FAILSAFE` (0x0020): failsafe-ben van/volt a relink óta (a relink utáni első POLL-válaszban még látszik).
- **M4↔M7 RPC v6**: `getExpRelink` (MyioExpRelink rekordok, gen-dedup), `expReqId` (ID-kérés egy címre), `InSnapshot.expRelinkGen`. **M4+M7 PÁROS flash!**
- **RPC v7 [4.6.2]**: a `MyioExpRelink` 46 B — az ID-válasz alapja is benne (`ptype, fw_major, fw_minor, proto_ver, uid[12]`; batch 6/hívás) → `expseen.jsn` ismert-panel nyilvántartás (10/E).

Opta-oldal (`_ExpProgram.ino`):

- JSON: minden bővítő-eredetű elem (`PCA`, `inputs`, `sensors` [klasszikus hőmérő EEPROMID], `groups`) `"off":1` mezőt kap, CSAK ha a gazda-bővítő offline
  (hiánya = elérhető). `info.json`: `"exp_q"`, `"exp_online":[cím…]`. Web var-blokk: `expOn` (bitmaszk), `expQ`.
- MQTT: `<base>/exp/N/status` = online|offline (retained); a bővítő-elemek HA discovery-je `availability` listát kap (`<base>/status` + `<base>/exp/N/status`, `avty_mode: all`).
  **[4.30]** Modbus-eszközönként `<base>/mbdev/<panel>/<slave>/status` = online|offline (retained; 10/E.8).
- evlog: `System,Expander,LOST,addr=N` / `BACK,addr=N,fs=<state>/<mode>,fsCount=,rst=,iwdg=,prog=match|DIFF[,locked]` / `PROG,addr=N,rows=,crc=` / `PROG-FAIL,…` / `OFFLINE,addr=N,boot`.
- Beállítások: `expfs.jsn` (root) `{"expfs":{"<cím>":{"fs","to","ma","rl","rt","as","ts","tp","pre":"<32 hex>"}}}`.
- Web-paraméterek: `exf_fs<cím>=0..3`, `exf_to<cím>=s`, `exf_ma<cím>=0|1`, `exf_rl<cím>=0|1`, `exf_rt<cím>=0|1`, `exf_as<cím>=0|1`,
  `exf_ts<cím>=0|1`, `exf_tp<cím>=s`; csillagos: `exf_sync*<cím>=1`, `exf_cap*<cím>=1`, `exf_view*<cím>=1`, `exf_reqid*<cím>=1`; AUX: `exa_m*<cím>*<pin>=0|1` (0-10 V / digitális ledszalag).
- Program-származtatás: bemenet `sw=(cím-1)*16+l` ↔ kimenet PCA `abs=(cím-1)*16+l` (2001+abs / 4001+abs fade), csoport csak ha minden tag helyi,
  PCA-termosztát csak ha az aktivátor (1..100) a panel 1Wire-slotja; `out_invert` = `PCA_invert` bitek; `in_press_ms` = pressTimeLimit.

Szerviz-eszköz: `tools/exp_flash.py cfg get|set …`, `bind rd|wr|clr|crc`, `save`, `id` (kiterjesztett kiírás), `sim` (failsafe-állapotgép).


## 10/H. MIA – myIO Intelligens Asszisztens, öntanuló réteg (/ai, ai.json) **[4.11+]**

Megfigyelő réteg (AI_PLAN.md): percenként olvassa a fűtés-jellegű termosztát-kötéseket
(`relay_thermoActivator` 1..100 = 1Wire eepromIndex, 300.. = univerzális szenzor; BE-küszöb < KI-küszöb)
és zónánként tanul (Arduino-független mag: `ai_core.h/.cpp`, host-teszt `bench_ai/`). Megfigyelőként **nem ír kimenetre.**
Mester-kapcsoló (`en`) + funkció-bitek (`feat`: 1 zóna-hőmodell, 2 ablaknyitás; **[4.12+]** 4 előfűtés, 32 fűtés-szünet —
beavatkozók, alapból KI; 8/16 fenntartva).

**`GET /ai.json`** *(editor/admin)*:
```json
{"en":1,"feat":39,"wd":50,"wm":5,"wh":30,"pm":120,"pd":3,"rdus":4210,"nx":360,"nxs":1,"zmax":16,
 "zones":[{"r":5,"s":17,"t":1820,"on":0,"hr":176,"cr":-79,"lag":8,"ov":31,"us":10,"duty":30,"cy":16,"conf":100,"we":0,"win":0,"mpd":34,
           "ps":1,"pt":360,"pg":2100,"pa":262,"pk":91,"pe":-2,"pc":7,"hold":0,"xa":0,"pn":7,"pw":0,"ww":0}]}
```
- `r` relé-ID, `s` forrás (1..100 1Wire eepromIndex | 300+idx uSensor), `t` °C×100 (−32768 = nincs érvényes érték),
  `on` relé-állapot, `hr`/`cr` felfűtési/hűlési sebesség °C/h×100 (EMA α = 1/8; a holt idő utáni szakaszból),
  `lag` holt idő perc (BE után ennyi, míg emelkedni kezd), `ov`/`us` túllövés/alálendülés °C×100,
  `duty` 24 h kitöltés %, `cy` lezárt BE-fázisok, `conf` 0..100 % (~8 fűtés + 8 hűlés minta), `we` ablaknyitások száma,
  `win` 1 = most „ablak nyitva?”, `mpd` perc / 1 °C (= 6000/hr).
- **[4.12+]** globál: `pm`/`pd` (előfűtés-plafon perc / napi max.), `rdus` az utolsó cél-slot olvasás ideje (µs),
  `nx` a legközelebbi relays.xml-betöltés az időzítőben (nap-perc, −1 = ma nincs több), `nxs` annak slotja.
  Zónánként (a tömb VÉGÉN — a régi kliens az első 15 mezőt olvassa): `ps` előfűtés-állapot (0 nincs terv, 1 terv,
  2 fut = MIA tartja a relét, 3 átadva, a cél-időpontig mér), `pt` a váltás ideje (nap-perc, −1), `pg` célhőfok = a cél-slot
  BE-küszöbe (°C×100), `pa` becsült / tényleges indítás (nap-perc, −1; `pa == pt` = nem kell), `pk` tanult korrekció ×100
  (50..250), `pe` utolsó eredmény perc (negatív = korábban érte el; −32768 = nincs), `pc` előfűtések száma, `hold`
  0 / 1 előfűtés / 2 fűtés-szünet, `xa` 1 = a zóna kizárva, `pn` eredmény-minták, `pw`/`ww` az utolsó megszakítás /
  szünet-vége oka (0 rendben/zárás, 1 bit KI, 2 ablak, 3 kézi kapcsolás, 4 hőmérő-kiesés, 5 fagyvédelem, 6 időtúllépés).
- Web var-blokk (`/ai`): `ai_en, ai_feat, ai_wd, ai_wm, ai_wh, ai_zmax, ai_z=[[r,s,t,on,hr,cr,lag,ov,us,duty,cy,conf,we,win,mpd],…]`
  + **[4.12+]** `ai_pm, ai_pd, ai_rdus, ai_nx, ai_nxs`, a zóna-tömb a fenti 12 mezővel bővül (`…,mpd,ps,pt,pg,pa,pk,pe,pc,hold,xa,pn,pw,ww`)
  + **[4.13+]** `ai_f3` (jelenlét-kapu), a zóna-tömb további 9 mezője: `lo` / `ln` előre-idő KI / BE (perc),
  `ob` / `ub` túllövés / alálendülés „előtte” (×100; 0 = nincs pillanatkép), `mo` / `mf` min. BE / KI (perc, 0 = auto),
  `xt` kizárva, `f3` állapot (0 bit KI, 1 él, 2 kizárva [xa/xt/késleltetett relé], 3 várakozik [conf < 50 %]), `fc` előre-kapcsolások
  + `relay_description`, `thermo_description`, `usens_description` (nevek).
- POST (ld. 4.): `ai_en`, `ai_feat`, `ai_wd`, `ai_wm`, `ai_wh`, `ai_reset`; **[4.12+]** `ai_pm`, `ai_pd`, `ai_xa`; **[4.13+]** `ai_xt`, `ai_mo*<relé>`, `ai_mf*<relé>`.
- evlog **[4.13+]**: `System,AI,TPI,R<n>,off|on,<T ×100>,<becsült elmozdulás ×100>,<előre-idő perc>` minden előre-kapcsolásnál.
- ai.jsn **[4.13+]** zóna-kulcsok: `lo,ln` (előre-idő ×16), `nlo,nln`, `ob,ub,fb` („előtte” + pillanatkép-flag), `fc`, `mo,mf`, `xt`.
- evlog: `System,AI,WIN,R<n>,open|close`; navbar **M68** (óránként legfeljebb egyszer).
  **[4.12+]** `System,AI,PRE,R<n>,start,<előfutás perc>,<T×100>,<cél×100>,<óó:pp>` / `…,done,<eltérés perc>,<T a célban×100>,<k×100>` /
  `…,abort,<win|ovr|sens|bit|timeout>`; `System,AI,WACT,R<n>,hold` / `…,release,<close|frost|ovr|sens|bit>`;
  navbar **M69** (előfűtés indult) / **M70** (fűtés-szünet), óránként legfeljebb egy-egy.
- Fájl: `ai.jsn` (root; SD → QSPI) `{"ai":{"v":1,"en","feat","wd","wm","wh","pm","pd","z":[{"r","s","hr","cr","lag"(perc×16),"ov","us","cy","nh","nc","nl","no","nu","we","pk","pn","pc","pe","xa"}]}}`
  (a `pm…xa` mezők 4.12+; hiányuk = alapérték, a régi fájl változtatás nélkül betöltődik);
  mentés konfig-változáskor azonnal, a tanult állapot legfeljebb 6 óránként / éjfélkor, ha változott. Más hőmérő ugyanazon a relén
  → a zóna tanult állapota törlődik (más fizika); megszűnt kötés → a zóna eltűnik.
- Soros: `?ai.` állapot-dump.
- Ablaknyitás: az utolsó `wm` perc esése ≥ `wd` ÉS (ha már van tanult hűlés) ≥ 3× a tanult hűlési sebesség; zárás +0,2 °C
  visszaépülésre vagy `wh` perc után. Nyitás alatt a fázisból nem tanul (szennyezett).
- Nem tanul: csonka (boot utáni) fázisból, 12 óránál hosszabb fázisból, 60 percnél hosszabb holt időből, érvénytelen mintából
  (szenzorhiba, −20..+60 °C-on kívül, >5 °C/perc ugrás).
- **Előfűtés [4.12+] (AI_PLAN 5b):** a váltást a `TimerCheck` végén egy passzív peek látja (a mai függő relays.xml-betöltések:
  timer event 1 = load all, 12 = relays.xml; percenként az utolsó betöltés-típus számít, mint a `load` változónál); a cél-slot
  `slot_N/relays.xml`-jét csak akkor olvassa (külön loop-menetben), ha a betöltés `pm`+30 percen belülre ért. Terv = azonos
  hőmérő, fűtés-jellegű, és a cél-BE ≥ a mostani BE + 0,2 °C. Indítás, ha `cél − most ≤ min((holt idő + ΔT×60/hr)×k/100, pm)`
  és: conf ≥ 50 %, nincs „nyitva?”, napi indítás < `pd`, a zóna nincs kizárva. **Termosztát-tartás:** a tartás alatt a
  `SensorActivatorChecker` a relét kihagyja, MIA `IoCmdRelayOn/Off`-fal vezérli a cél-küszöbökkel; a slot betöltésekor
  (a küszöbök = cél) átadja, legkésőbb cél + 5 perckor. Eredmény a cél-időpontban → `k` EMA (az első 4 mintánál α = 1/2,
  utána 1/4). Megszakítás: kézi/más kapcsolás (a relé eltér a kívánttól), ablak, 3 érvénytelen minta, bit KI.
- **Fűtés-szünet [4.12+]:** a WINDOW bittel együtt; „nyitva?” → tartás + KI; old: zárás, `wh`+1 perc, ≤ 8,0 °C (fagyvédelem),
  kézi kapcsolás, bit KI. Ugyanarra a nyitásra nem tart újra.
