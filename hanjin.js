const VERSION = '1.0.37';

  // ===== 설정 상수 =====
  const CONFIG = {
    boardUrl: 'http://gdadmin.petpharm.co.kr/board/article_list.php?bdId=qa&searchDateFl=regDt',
    replyUrl: (sno) =>
      'http://gdadmin.petpharm.co.kr/board/article_write.php?bdId=qa&searchDateFl=regDt&sno=' +
      encodeURIComponent(sno) + '&mode=reply',
    memberListUrl: (id) =>
      'http://gdadmin.petpharm.co.kr/member/member_list.php?searchFl=y&key=memId&searchKind=equalSearch&keyword=' +
      encodeURIComponent(id) + '&searchPeriod=-1',
    memberDetailUrl: (memNo) =>
      'http://gdadmin.petpharm.co.kr/share/member_crm_detail.php?memNo=' +
      encodeURIComponent(memNo) + '&navTabs=detail',
    hanjinUrl: 'https://focus.hanjin.com/return/listup2',
    sheetId: '11H5rWjp-h3HkIEiHyfGQVQwjrJTiT9d7USMHJUizB-0',
    sheetUrl: 'https://docs.google.com/spreadsheets/d/11H5rWjp-h3HkIEiHyfGQVQwjrJTiT9d7USMHJUizB-0/edit?gid=0#gid=0',
    sheetCsvUrl: 'https://docs.google.com/spreadsheets/d/11H5rWjp-h3HkIEiHyfGQVQwjrJTiT9d7USMHJUizB-0/export?format=csv&gid=0',
    replyTitle: '답변완료☏',
    templateLabel: '[고도몰] 1:1문의 반품신청건에 대한 안내 답변(고정)',
    timeoutMs: 20000,
    pollMs: 300,
  };

  const STATE_KEY = 'petpharmReturnState';

  // ===== 상태 (사이트 간 공유) =====
  function loadState() {
    try {
      const raw = GM_getValue(STATE_KEY, '');
      if (raw) {
        const st = JSON.parse(raw);
        return Object.assign(
          { running: false, stage: 'idle', queue: [], current: null, results: [], logs: [] }, st);
      }
    } catch (e) { /* 무시 */ }
    return { running: false, stage: 'idle', queue: [], current: null, results: [], logs: [] };
  }
  function saveState(st) {
    GM_setValue(STATE_KEY, JSON.stringify(st));
  }
  function log(msg) {
    const st = loadState();
    st.logs.push('[' + new Date().toLocaleTimeString('ko-KR') + '] ' + msg);
    if (st.logs.length > 300) st.logs = st.logs.slice(-300);
    saveState(st);
    renderPanel();
    console.log('[펫팜 반품접수]', msg);
  }
  // 실패 시 중단: 대기열·현재 건은 확인용으로 남기고 running만 끈다.
  // 다시 시작하려면 패널에서 이름을 넣고 시작을 누르면 상태가 초기화된다.
  function fail(msg) {
    const st = loadState();
    st.running = false;
    st.stage = 'error';
    saveState(st);
    log('⛔ 중단: ' + msg);
    renderPanel();
    alert('펫팜 반품접수 중단\n' + msg + '\n화면과 로그에서 어디까지 됐는지 확인하세요.');
  }
  function stopAll() {
    const st = loadState();
    st.running = false;
    st.stage = 'idle';
    st.queue = [];
    st.current = null;
    saveState(st);
    log('중지됨 (대기열 삭제)');
    renderPanel();
  }
  function assertRunning() {
    if (!loadState().running) throw new Error('사용자가 중지했습니다.');
  }

  // ===== 공통 도우미 =====
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const stripKey = (s) => norm(s).replace(/[\s*]/g, '');
  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  async function waitFor(fn, desc, timeoutMs) {
    const limit = timeoutMs || CONFIG.timeoutMs;
    const start = Date.now();
    for (;;) {
      let v = null;
      try { v = fn(); } catch (e) { /* 계속 대기 */ }
      if (v) return v;
      if (Date.now() - start > limit) throw new Error(desc + ' 대기 시간 초과');
      await sleep(CONFIG.pollMs);
    }
  }

  // 값을 한 번에 입력한다 (타이핑 아님).
  // 프레임워크(React 등)가 값 변경을 인식하도록 focus 후 insertText를 우선 쓰고,
  // 실패하면 네이티브 setter + InputEvent로 넣는다.
  function setValue(el, value) {
    el.focus();
    let inserted = false;
    try {
      el.select();
      inserted = document.execCommand('insertText', false, value);
    } catch (e) { inserted = false; }
    if (!inserted || el.value !== value) {
      const proto = el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value');
      if (setter && setter.set) setter.set.call(el, value);
      else el.value = value;
      el.dispatchEvent(new InputEvent('input', {
        bubbles: true, inputType: 'insertText', data: value,
      }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  }
  function setSelectByText(sel, text) {
    const opt = Array.from(sel.options).find((o) => norm(o.textContent) === text)
      || Array.from(sel.options).find((o) => norm(o.textContent).includes(text));
    if (!opt) return false;
    sel.value = opt.value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return norm(sel.options[sel.selectedIndex].textContent) === text;
  }
  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }
  // root 내부에서만 보이는 버튼/링크 찾기 (메인 화면 요소와 충돌 방지)
  function findButtonIn(root, text, exact) {
    const els = Array.from((root || document).querySelectorAll(
      'button, a, input[type="button"], input[type="submit"]'));
    return els.find((el) => {
      if (!isVisible(el)) return false;
      const t = norm(el.textContent || el.value || '');
      return exact ? t === text : t.includes(text);
    }) || null;
  }
  async function fetchDoc(url) {
    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetch(url, { credentials: 'include' });
        break;
      } catch (e) {
        if (attempt >= 2) throw e;
        await sleep(800);
      }
    }
    if (!res.ok) throw new Error('페이지 조회 실패 (' + res.status + '): ' + url);
    const html = await res.text();
    return new DOMParser().parseFromString(html, 'text/html');
  }

  // 주소에서 "시도 시군구" 추출 (예: 서울특별시 서초구 … → 서울 서초구, 경기도 성남시 분당구 … → 경기 성남시)
  function sidoSigungu(address) {
    const sidoMap = {
      '서울특별시': '서울', '부산광역시': '부산', '대구광역시': '대구', '인천광역시': '인천',
      '광주광역시': '광주', '대전광역시': '대전', '울산광역시': '울산', '세종특별자치시': '세종',
      '경기도': '경기', '강원특별자치도': '강원', '강원도': '강원',
      '충청북도': '충북', '충청남도': '충남', '전북특별자치도': '전북', '전라북도': '전북',
      '전라남도': '전남', '경상북도': '경북', '경상남도': '경남',
      '제주특별자치도': '제주', '제주도': '제주',
    };
    const tokens = norm(address).split(' ').filter(Boolean);
    if (!tokens.length) return '';
    const sido = sidoMap[tokens[0]] || tokens[0];
    const second = tokens[1] || '';
    if (/(시|군|구)$/.test(second)) return sido + ' ' + second;
    return sido;
  }

  // ===== 1단계: 게시글·회원정보 준비 (fetch 파싱) =====
  function parseBoardRows(rows, name) {
    const authorRe = new RegExp('([A-Za-z0-9_.\\-]+)\\s*\\(\\s*' + escapeRegExp(name) + '\\s*\\)');
    const candidates = [];
    let nameMatches = 0;
    for (const tr of rows) {
      const text = norm(tr.textContent);
      const authorMatch = text.match(authorRe); // 제목 속 괄호가 아닌 작성자 "아이디(이름)"만
      if (!authorMatch) continue;
      nameMatches++;
      // sno는 btnView/btnReplyWrite 인자에서만 읽는다. 번호 칸(125 등)은 sno가 아니다.
      const html = tr.innerHTML || '';
      const snoMatch = html.match(/btn(?:View|ReplyWrite)\('[^']+',\s*(\d+)\)/)
        || html.match(/sno=(\d+)/);
      if (!snoMatch) {
        log(name + ': 게시글 번호(sno)를 읽지 못한 행을 건너뜁니다.');
        continue;
      }
      const cells = Array.from(tr.querySelectorAll('td')).map((td) => norm(td.textContent));
      candidates.push({
        sno: snoMatch[1],
        authorId: authorMatch[1],
        done: cells.some((c) => c === '답변완료'), // 답변상태 칸만 판단
      });
    }
    return { candidates, nameMatches };
  }

  async function prepareCase(name) {
    // 현재 화면 목록(검색 조건 적용 상태)을 먼저 보고, 없으면 목록 주소를 조회한다.
    // 주소만으로 조회하면 날짜 조건이 달라져 최신 글이 안 나올 수 있다.
    let parsed = { candidates: [], nameMatches: 0 };
    let rowCount = 0;
    if (location.pathname.includes('article_list.php')) {
      const rows = Array.from(document.querySelectorAll('tr'));
      rowCount = rows.length;
      parsed = parseBoardRows(rows, name);
    }
    if (!parsed.candidates.length) {
      const board = await fetchDoc(CONFIG.boardUrl);
      const rows = Array.from(board.querySelectorAll('tr'));
      rowCount = rows.length;
      const fetched = parseBoardRows(rows, name);
      if (fetched.candidates.length) parsed = fetched;
      else parsed.nameMatches += fetched.nameMatches;
    }
    const targets = parsed.candidates.filter((c) => !c.done)
      .sort((a, b) => Number(b.sno) - Number(a.sno)); // 가장 최근 글 먼저
    if (!targets.length) {
      log(name + ': 답변완료 아닌 게시글을 찾지 못해 건너뜁니다. (작성자 일치 ' +
        parsed.nameMatches + '건, 후보 ' + parsed.candidates.length +
        '건, 목록 행 ' + rowCount + '개 확인)');
      return null;
    }
    if (targets.length > 1) {
      log(name + ': 후보 ' + targets.length + '건 중 가장 최근 글(sno=' + targets[0].sno + ')을 사용합니다.');
    }
    const target = targets[0];

    // 회원 목록에서 memNo 추출: 아이디 일치 행 안에서만 찾는다.
    const listDoc = await fetchDoc(CONFIG.memberListUrl(target.authorId));
    const memberRows = Array.from(listDoc.querySelectorAll('tr'))
      .filter((tr) => norm(tr.textContent).includes(target.authorId));
    let memNo = null;
    let memNoSource = '';
    for (const row of memberRows) {
      const modifyLink = row.querySelector('a[href*="member_modify.php"]');
      const m = modifyLink && (modifyLink.getAttribute('href') || '').match(/memNo=(\d+)/);
      if (m) { memNo = m[1]; memNoSource = '수정 링크'; break; }
      const htmlMatch = (row.innerHTML || '').match(/memNo[=:'",\s&;]+(\d+)/);
      if (htmlMatch) { memNo = htmlMatch[1]; memNoSource = '행 안 memNo'; break; }
      // 체크박스/숨은 입력값이 회원번호인 경우가 있다(실측). 종류 순으로 고른다.
      const inputs = Array.from(row.querySelectorAll('input'))
        .filter((i) => /^\d+$/.test(i.value || ''));
      const pick = inputs.find((i) => i.type === 'checkbox')
        || inputs.find((i) => i.type === 'hidden')
        || null;
      if (pick) {
        memNo = pick.value;
        memNoSource = '행 입력값(' + pick.type + ', 후보 ' +
          inputs.map((i) => i.type + '=' + i.value).join(', ') + ')';
        break;
      }
    }
    if (!memNo) {
      log(name + ': 회원 목록에서 아이디 일치 행 ' + memberRows.length + '개');
      memberRows.slice(0, 3).forEach((tr) => {
        const links = Array.from(tr.querySelectorAll('a,button,input')).map((a) =>
          (a.getAttribute('href') || a.getAttribute('onclick') || a.value || norm(a.textContent)).slice(0, 90)).join(' | ');
        log('회원행: ' + norm(tr.textContent).slice(0, 120) + ' || ' + links);
      });
      throw new Error(name + ': 회원번호(memNo)를 찾지 못했습니다. (아이디 ' + target.authorId + ')');
    }
    log(name + ': 회원번호 ' + memNo + ' (' + memNoSource + ')');

    // 회원 상세에서 필드 파싱 + 본인 확인
    const detail = await fetchDoc(CONFIG.memberDetailUrl(memNo));
    const field = (fieldName) => {
      const el = detail.querySelector('[name="' + fieldName + '"]');
      if (!el) return '';
      return norm(el.value !== undefined && el.value !== '' ? el.value : el.textContent);
    };
    const member = {
      company: field('company'),
      ceo: field('ceo'),
      cellPhone: field('cellPhone'),
      phone: field('phone'),
      zonecode: field('zonecode'),
      address: field('address'),
      addressSub: field('addressSub'),
    };
    const detailText = detail.body ? norm(detail.body.textContent) : '';
    if (!detailText.includes(target.authorId) && field('memNm') !== name) {
      throw new Error(name + ': 회원 상세에서 아이디/이름이 일치하지 않아 중단합니다. (회원번호 ' + memNo + ')');
    }
    if (!member.company || !member.ceo || !member.address) {
      throw new Error(name + ': 회원정보(약국명/대표자명/주소)가 비어 있습니다.');
    }
    const sheetLine = member.company + '(' + member.ceo + '/' + sidoSigungu(member.address) + ')';
    log(name + ': 게시글 sno=' + target.sno + ', ' + sheetLine);
    return { name, sno: target.sno, member, sheetLine };
  }

  let processingNext = false;
  async function processNext() {
    if (processingNext) return;
    processingNext = true;
    try { await processNextInner(); } finally { processingNext = false; }
  }
  async function processNextInner() {
    const st = loadState();
    if (!st.running) return;
    if (!st.queue.length) {
      st.running = false;
      st.stage = 'idle';
      st.current = null;
      saveState(st);
      log('✅ 모든 건 완료.');
      renderPanel();
      return;
    }
    const name = st.queue.shift();
    st.current = { name };
    st.stage = 'prepare';
    saveState(st);
    log('▶ ' + name + ' 시작 (남은 ' + st.queue.length + '건)');
    try {
      const prepared = await prepareCase(name);
      const st2 = loadState();
      if (!st2.running) return; // 중지됨
      if (!prepared) {
        st2.current = null;
        st2.stage = 'next';
        saveState(st2);
        processNext();
        return;
      }
      st2.current = prepared;
      st2.stage = 'reply';
      saveState(st2);
      location.href = CONFIG.replyUrl(prepared.sno);
    } catch (e) {
      fail(name + ': ' + e.message);
    }
  }

  // ===== 2단계: 답변 작성 페이지 자동 입력 =====
  function editorBodyText() {
    let text = '';
    const walk = (doc) => {
      if (!doc || !doc.body) return;
      text += ' ' + norm(doc.body.textContent);
      doc.querySelectorAll('iframe').forEach((f) => {
        try { walk(f.contentDocument); } catch (e) { /* 무시 */ }
      });
    };
    walk(document);
    return text;
  }

  let replyRunning = false;
  async function doReply() {
    if (replyRunning) return;
    replyRunning = true;
    const st = loadState();
    const cur = st.current;
    if (!cur) return;
    try {
      const selects = await waitFor(
        () => document.querySelectorAll('select').length >= 2 && document.querySelectorAll('select'),
        '답변 폼'
      );
      const titleInput = await waitFor(
        () => document.querySelector('input[name="answerSubject"]'), '답변 제목 칸');
      const statusSel = Array.from(selects).find((s) =>
        Array.from(s.options).some((o) => norm(o.textContent) === '답변완료'));
      const templateSel = Array.from(selects).find((s) =>
        Array.from(s.options).some((o) => norm(o.textContent) === CONFIG.templateLabel));
      if (!templateSel) throw new Error('게시글 양식 콤보를 찾지 못했습니다.');
      // 답변 상태 콤보 기본값이 답변완료일 수 있어 중복 판단에 쓰지 않는다.
      // 중복 방지는 게시판 목록의 답변상태로 이미 확인했다.

      // 양식은 직접 클릭해야 저장된 양식이 불러와짐: 콤보 클릭 → 옵션 클릭 → 2초 대기
      const templateOpt = Array.from(templateSel.options)
        .find((o) => norm(o.textContent) === CONFIG.templateLabel);
      if (!templateOpt) throw new Error('고정 양식을 찾지 못했습니다.');
      templateSel.focus();
      templateSel.click();
      await sleep(300);
      templateOpt.selected = true;
      templateSel.value = templateOpt.value;
      templateOpt.click();
      templateSel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      templateSel.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      templateSel.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      templateSel.dispatchEvent(new Event('input', { bubbles: true }));
      templateSel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(2000);
      log(cur.name + ': 고정 양식 본문 적용 확인');

      if (statusSel && !setSelectByText(statusSel, '답변완료')) {
        throw new Error('답변 상태를 답변완료로 바꾸지 못했습니다.');
      }
      setValue(titleInput, CONFIG.replyTitle);
      if (titleInput.value !== CONFIG.replyTitle) {
        throw new Error('답변 제목이 입력되지 않았습니다.');
      }

      const saveBtn = findButtonIn(document, '저장하기', true);
      if (!saveBtn) throw new Error('저장하기 버튼을 찾지 못했습니다.');
      assertRunning();
      const st2 = loadState();
      st2.stage = 'reply-saving';
      saveState(st2);
      log(cur.name + ': 답변 저장 클릭');
      saveBtn.click();

      // 저장 완료 감지: 완료 문구 또는 답변 작성 페이지를 벗어남.
      // 검증 실패로 페이지에 머물면 시간 초과로 중단한다(자동 재시도 없음).
      await waitFor(
        () => norm(document.body.textContent).includes('저장이 완료')
          || !location.pathname.includes('article_write.php'),
        '답변 저장 완료', 15000
      );
      const st3 = loadState();
      if (!st3.running) return;
      st3.stage = 'hanjin';
      saveState(st3);
      log(cur.name + ': 답변 완료 → 한진으로 이동');
      location.href = CONFIG.hanjinUrl;
    } catch (e) {
      fail(cur.name + ' 답변 단계: ' + e.message);
    }
  }

  // ===== 3단계: 한진 단건입력 자동화 (모달 내부로 한정) =====
  // 보이는 모달/팝업 제목 후보 수집 (진단용)
  function visibleDialogTitles() {
    const titles = [];
    document.querySelectorAll('h1,h2,h3,h4,[class*="title"],[class*="Title"],[role="dialog"]')
      .forEach((el) => {
        if (!isVisible(el)) return;
        const t = norm(el.textContent);
        if (t && t.length <= 40) titles.push(t);
      });
    return Array.from(new Set(titles)).slice(0, 15);
  }

  // 제목 텍스트를 가진 가장 작은 조상 컨테이너 중 필수 문구를 모두 포함하는 것 = 모달 루트
  function findModalRoot(titleText, mustContain) {
    const titleEls = Array.from(document.querySelectorAll('div,span,h1,h2,h3,h4,p,strong'))
      .filter((el) => isVisible(el) && norm(el.textContent).includes(titleText)
        && norm(el.textContent).length <= titleText.length + 10);
    for (const titleEl of titleEls) {
      let node = titleEl;
      for (let depth = 0; depth < 12 && node && node !== document.body; depth++) {
        const text = norm(node.textContent);
        if (mustContain.every((s) => text.includes(s))) return node;
        node = node.parentElement;
      }
    }
    return null;
  }
  const danGeonModal = () =>
    findModalRoot('반품 집하지시 단건입력', ['보내는 분 정보', '받는 분 정보', '저장']);
  const addressModal = () =>
    findModalRoot('주소 검색', ['검색']) || findModalRoot('주소검색', ['검색']);

  // root 안에서 라벨(정확히 일치)이 occurrence번째인 행의, 라벨 뒤 첫 입력칸
  function inputByLabelIn(root, label, occurrence) {
    const key = stripKey(label);
    const labels = Array.from(root.querySelectorAll('label, td, th, span, div, p'))
      .filter((el) => isVisible(el) && stripKey(el.textContent) === key);
    const el = labels[occurrence || 0];
    if (!el) return null;
    const inputs = Array.from(root.querySelectorAll('input'))
      .filter((i) => isVisible(i) && i.type !== 'hidden'
        && (el.compareDocumentPosition(i) & Node.DOCUMENT_POSITION_FOLLOWING));
    return inputs[0] || null;
  }
  // 라벨 행 안의 버튼(돋보기 등)
  function buttonInLabelRow(root, label, occurrence) {
    const key = stripKey(label);
    const labels = Array.from(root.querySelectorAll('label, td, th, span, div, p'))
      .filter((el) => isVisible(el) && stripKey(el.textContent) === key);
    const el = labels[occurrence || 0];
    if (!el) return null;
    let node = el;
    for (let depth = 0; depth < 5 && node && node !== root.parentElement; depth++) {
      const btn = Array.from(node.querySelectorAll('button, a, [onclick], span, i, img, svg'))
        .filter((b) => isVisible(b)
          && (el.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
          && norm(b.textContent).length <= 4)
        .sort((a, b) => {
          const score = (x) => (x.tagName === 'BUTTON' || x.tagName === 'A' ? 0 : x.hasAttribute('onclick') ? 1 : 2);
          return score(a) - score(b);
        })[0];
      if (btn) return btn;
      node = node.parentElement;
    }
    return null;
  }

  let hanjinRunning = false;
  async function doHanjin() {
    if (hanjinRunning) return;
    hanjinRunning = true;
    const st = loadState();
    const cur = st.current;
    if (!cur || !cur.member) return;
    const m = cur.member;
    try {
      // 단건입력 모달 열기 (이미 열려 있으면 그대로 사용)
      let modal = danGeonModal();
      if (!modal) {
        const openBtn = await waitFor(
          () => findButtonIn(document, '단건입력', true), '단건입력 버튼');
        log(cur.name + ': 단건입력 버튼 클릭');
        openBtn.click();
        modal = await waitFor(() => danGeonModal(), '단건입력 모달').catch((e) => {
          log('보이는 모달 제목: ' + (visibleDialogTitles().join(' / ') || '(없음)'));
          throw e;
        });
      }
      log(cur.name + ': 한진 단건입력 모달 확인');

      // 보내는 분 주소 행(첫 번째 주소 행)의 돋보기 클릭
      const addrBtn = modal.querySelector('button.button i.icon-search-dots')?.closest('button')
        || buttonInLabelRow(modal, '주소', 0);
      if (!addrBtn) throw new Error('보내는 분 주소검색(돋보기) 버튼을 찾지 못했습니다.');
      assertRunning();
      log(cur.name + ': 주소검색 버튼 클릭');
      addrBtn.click();

      // 주소검색 모달 내부로 한정 (운송장 검색칸 등 메인 화면 요소 제외)
      const addrModal = await waitFor(() => {
        const isAddrInput = (i) => isVisible(i) && !i.readOnly
          && /검색어|도로명|지번|건물명/.test(i.placeholder || '')
          && !/운송장/.test(i.placeholder || '');
        let root = addressModal();
        let input = document.querySelector('input.address-search-header__input');
        if (input && input.offsetParent === null && !input.getClientRects().length) input = null;
        if (!input && root) input = Array.from(root.querySelectorAll('input')).find(isAddrInput);
        if (!input) {
          // 제목 표기가 달라도 검색칸이 있는 컨테이너를 주소검색 모달로 본다
          input = Array.from(document.querySelectorAll('input')).find(isAddrInput);
          if (!input) return null;
          let node = input.parentElement;
          root = null;
          for (let depth = 0; depth < 10 && node && node !== document.body; depth++) {
            if (findButtonIn(node, '검색', true)) { root = node; break; }
            node = node.parentElement;
          }
          if (!root) return null;
        }
        return { root: root || document.body, input };
      }, '주소검색 모달').catch((e) => {
        log('보이는 모달 제목: ' + (visibleDialogTitles().join(' / ') || '(없음)'));
        throw new Error('주소검색 모달이 열리지 않았습니다.');
      });
      log(cur.name + ': 주소검색 모달 확인, 주소 입력');
      setValue(addrModal.input, m.address);
      if (addrModal.input.value !== m.address) {
        throw new Error('주소 검색칸에 주소가 입력되지 않았습니다.');
      }
      // 검색 실행: "검색" 버튼 또는 검색칸 오른쪽 돋보기 버튼
      let modalSearchBtn = addrModal.root.querySelector('button.address-search-header__btn')
        || document.querySelector('button.address-search-header__btn')
        || findButtonIn(addrModal.root, '검색', true);
      if (!modalSearchBtn) {
        modalSearchBtn = Array.from(addrModal.root.querySelectorAll('button, a'))
          .filter((b) => isVisible(b)
            && (addrModal.input.compareDocumentPosition(b)
              & Node.DOCUMENT_POSITION_FOLLOWING))
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0]
          || null;
      }
      if (!modalSearchBtn) throw new Error('주소검색 모달의 검색 버튼을 찾지 못했습니다.');
      log(cur.name + ': 주소 검색 실행');
      modalSearchBtn.click();

      // 결과 선택: .row 안 첫 번째 dd(도로명) 링크, 주소 토큰이 가장 많이 겹치는 행
      const tokens = norm(m.address).split(' ').filter((t) => t.length > 1);
      const roadLink = await waitFor(() => {
        // 각 행의 첫 번째 dd 속 a만 후보
        const links = Array.from(document.querySelectorAll('.row .cell1'))
          .map((cell) => cell.querySelector('dl:first-of-type dd a[href]'))
          .filter((a) => a && isVisible(a));
        // 행마다 첫 번째 dd(도로명)만 후보로
        const firsts = [];
        const seenRows = new Set();
        for (const a of links) {
          const row = a.closest('.row') || a;
          if (seenRows.has(row)) continue;
          seenRows.add(row);
          firsts.push(a);
        }
        if (!firsts.length) return null;
        let best = null;
        let bestScore = -1;
        for (const a of firsts) {
          const score = tokens.filter((t) => a.textContent.includes(t)).length;
          if (score > bestScore) { bestScore = score; best = a; }
        }
        return bestScore > 0 ? best : firsts[0];
      }, '주소 검색 결과');
      roadLink.click();
      log(cur.name + ': 주소검색 결과 선택');

      // 상세주소 입력 → 주소 입력 (주소검색 모달 내부)
      const detailInput = await waitFor(
        () => {
          const label = Array.from(document.querySelectorAll('label, div, span, p'))
            .find((e) => isVisible(e) && norm(e.textContent) === '상세주소 입력');
          if (label) {
            let node = label.parentElement;
            for (let d = 0; d < 4 && node; d++) {
              const inp = Array.from(node.querySelectorAll('input'))
                .find((i) => isVisible(i) && !i.readOnly && i !== addrModal.input);
              if (inp) return inp;
              node = node.parentElement;
            }
          }
          return Array.from(document.querySelectorAll('input')).find((i) =>
            isVisible(i) && !i.readOnly && i !== addrModal.input
            && /상세/.test(i.placeholder || ''));
        },
        '상세주소 입력칸'
      );
      setValue(detailInput, m.addressSub || '');
      const addrConfirmBtn = findButtonIn(document, '주소 입력', false)
        || findButtonIn(addrModal.root, '확인', true);
      if (!addrConfirmBtn) throw new Error('주소 입력 버튼을 찾지 못했습니다.');
      addrConfirmBtn.click();
      await sleep(800);

      // 주소가 보내는 분 행에 채워졌는지 확인
      modal = danGeonModal();
      if (!modal) throw new Error('주소 입력 후 단건입력 모달을 찾지 못했습니다.');
      await waitFor(() => {
        modal = danGeonModal();
        if (!modal) return null;
        const zip = inputByLabelIn(modal, '주소', 0);
        if (zip && norm(zip.value)) return zip;
        return Array.from(modal.querySelectorAll('input'))
          .find((i) => /^\d{5}$/.test(norm(i.value))) || null;
      }, '보내는 분 주소 입력', 5000).catch(() => {
        throw new Error('보내는 분 주소가 채워지지 않았습니다.');
      });
      log(cur.name + ': 보내는 분 주소 입력 확인');

      // 보내는 분/전화번호: 우편번호 칸 뒤 순서 (기본주소, 상세주소, 보내는 분, 담당자, 전화번호, 휴대폰번호)
      const elInputs = Array.from(modal.querySelectorAll('input.el-input__inner'));
      const zipIdx = elInputs.findIndex((i) => /^\d{5}$/.test(norm(i.value)));
      const senderInput = elInputs[zipIdx + 3];
      const telInput = elInputs[zipIdx + 5];
      const mobileInput = elInputs[zipIdx + 6];
      if (!senderInput || !telInput) throw new Error('보내는 분/전화번호 칸을 찾지 못했습니다.');
      setValue(senderInput, m.ceo);
      const tel = (m.cellPhone || '').replace(/[^0-9]/g, '').startsWith('010')
        ? m.cellPhone
        : (m.phone || m.cellPhone);
      if (!tel) throw new Error('회원 전화번호가 없습니다.');
      setValue(telInput, tel);
      if (mobileInput) setValue(mobileInput, '');
      if (senderInput.value !== m.ceo || telInput.value !== tel) {
        throw new Error('보내는 분/전화번호 입력이 반영되지 않았습니다.');
      }
      log(cur.name + ': 보내는 분/전화번호 입력 확인');

      // 저장: 모달 하단 저장 버튼만 (메인 화면 저장 버튼 제외)
      const saveBtns = Array.from(modal.querySelectorAll(
        'button, a, input[type="button"], input[type="submit"]'))
        .filter((el) => isVisible(el) && norm(el.textContent || el.value || '') === '저장');
      const saveBtn = saveBtns[saveBtns.length - 1];
      if (!saveBtn) throw new Error('단건입력 모달의 저장 버튼을 찾지 못했습니다.');
      assertRunning();
      log(cur.name + ': 한진 저장 클릭');
      saveBtn.click();

      // 완료 팝업 또는 오류 팝업 감지
      const outcome = await waitFor(() => {
        const popups = Array.from(document.querySelectorAll('div, span, p'))
          .filter((el) => isVisible(el))
          .map((el) => norm(el.textContent))
          .filter((t) => t && t.length <= 200);
        if (popups.some((t) => t.includes('반품 집하 지시 요청이 처리되었습니다'))) return 'ok';
        const err = popups.find((t) =>
          /잘못된|실패|입력해 ?주세요|이미 접수|오류가 발생/.test(t));
        return err ? 'error:' + err : null;
      }, '한진 접수 결과 팝업', 15000);
      if (outcome !== 'ok') {
        throw new Error('한진 저장 결과: ' + outcome.slice(6));
      }
      const okBtn = findButtonIn(document, '확인', true);
      if (okBtn) okBtn.click();
      await sleep(400);

      const st2 = loadState();
      if (!st2.running) return;
      st2.results.push(cur.sheetLine);
      st2.stage = 'sheet';
      saveState(st2);
      log('✅ ' + cur.name + ' 접수 완료: ' + cur.sheetLine + ' → 시트 작성으로 이동');
      location.href = CONFIG.sheetUrl;
    } catch (e) {
      fail(cur.name + ' 한진 단계: ' + e.message);
    }
  }


  // ===== 4단계: 구글시트 B열 직접 작성 =====
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else cell += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        rows.push(row); row = [];
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function gmGet(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, anonymous: false,
        onload: (res) => (res.status >= 200 && res.status < 300)
          ? resolve(res.responseText)
          : reject(new Error('HTTP ' + res.status)),
        onerror: () => reject(new Error('요청 실패')),
        ontimeout: () => reject(new Error('요청 시간 초과')),
        timeout: 15000,
      });
    });
  }

  function pressKey(el, key) {
    const opts = { key, code: key === 'Enter' ? 'Enter' : key, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
  }

  let sheetRunning = false;
  async function doSheet() {
    if (sheetRunning) return;
    sheetRunning = true;
    const st = loadState();
    const cur = st.current;
    const finish = () => {
      const st2 = loadState();
      st2.current = null;
      st2.stage = 'next';
      saveState(st2);
      location.href = CONFIG.boardUrl;
    };
    if (!cur || !cur.sheetLine) { finish(); return; }
    try {
      // CSV로 B열 마지막 내용 행 계산 (로그인 쿠키 사용)
      const csv = await gmGet(CONFIG.sheetCsvUrl);
      if (/^\s*</.test(csv)) throw new Error('시트 CSV를 받지 못했습니다(로그인 확인 필요)');
      const rows = parseCsv(csv);
      const bValues = rows.map((r) => norm(r[1] || ''));
      if (bValues.includes(norm(cur.sheetLine))) {
        log(cur.name + ': 시트 B열에 같은 줄이 이미 있어 작성 생략');
        finish();
        return;
      }
      let lastRow = 0;
      bValues.forEach((v, i) => { if (v) lastRow = i + 1; });
      const targetRow = lastRow + 1;
      log(cur.name + ': 시트 B' + targetRow + '에 작성 시도');

      // 이름 상자로 셀 이동
      const nameBox = await waitFor(() => {
        const inputs = Array.from(document.querySelectorAll('input'));
        return inputs.find((i) => {
          const label = (i.getAttribute('aria-label') || '') + ' ' + (i.title || '');
          return /이름 상자|Name Box|이름상자/i.test(label) && isVisible(i);
        }) || document.querySelector('input.waffle-name-box')
          || inputs.find((i) => isVisible(i) && /^[A-Z]+\d+$/.test(i.value || '')
            && i.getBoundingClientRect().top < 200);
      }, '이름 상자', 15000);
      nameBox.focus();
      nameBox.select();
      setValue(nameBox, 'B' + targetRow);
      nameBox.focus();
      pressKey(nameBox, 'Enter');
      await sleep(800);

      // 셀 입력: 붙여넣기 이벤트 시도 후 타이핑 이벤트, Enter 확정
      const grid = document.querySelector('.grid-container, [role="grid"], canvas')
        || document.body;
      grid.focus && grid.focus();
      let pasted = false;
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', cur.sheetLine);
        pasted = document.dispatchEvent(new ClipboardEvent('paste', {
          bubbles: true, cancelable: true, clipboardData: dt,
        }));
      } catch (e) { pasted = false; }
      await sleep(500);
      // 붙여넣기가 안 먹었으면 셀 편집기(텍스트 영역)가 열렸는지 보고 직접 입력
      const editor = document.querySelector('textarea.cell-input, .cell-input textarea, textarea[aria-label]');
      if (editor && isVisible(editor)) {
        setValue(editor, cur.sheetLine);
      } else if (!pasted) {
        // 타이핑 시작 이벤트로 편집 모드 진입 시도
        pressKey(document.activeElement || document.body, cur.sheetLine[0]);
        await sleep(500);
        const ed2 = document.querySelector('textarea.cell-input, .cell-input textarea, textarea[aria-label]');
        if (ed2 && isVisible(ed2)) setValue(ed2, cur.sheetLine);
      }
      pressKey(document.activeElement || document.body, 'Enter');
      await sleep(1500);
      log(cur.name + ': 시트 B' + targetRow + ' 작성 완료(화면에서 확인하세요)');
    } catch (e) {
      log('⚠️ ' + cur.name + ': 시트 작성 실패 - ' + e.message + ' (접수는 완료, 줄: ' + cur.sheetLine + ')');
    }
    finish();
  }

  // ===== 패널 UI (gdadmin) / 상태 표시 (한진) =====
  let panelEls = null;
  function renderPanel() {
    if (!panelEls) return;
    const st = loadState();
    panelEls.log.textContent = st.logs.join('\n');
    panelEls.log.scrollTop = panelEls.log.scrollHeight;
    panelEls.results.value = st.results.join('\n');
    panelEls.status.textContent = st.running
      ? '진행 중: ' + (st.current ? st.current.name : '') + ' / 남은 ' + st.queue.length + '건'
      : '대기 중';
  }
  async function copyText(text, el) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      if (el) {
        el.select();
        return document.execCommand('copy');
      }
      return false;
    }
  }


  // 접힘 아이콘(원형 한진 버튼) + 펼침/접힘 애니메이션
  function makeCollapsible(box, fabId, startOpen) {
    if (!document.getElementById('pp-fab-style')) {
      const style = document.createElement('style');
      style.id = 'pp-fab-style';
      style.textContent = '.pp-fab:hover{transform:scale(1.08)}';
      document.head.appendChild(style);
    }
    const fab = document.createElement('button');
    fab.id = fabId;
    fab.className = 'pp-fab';
    fab.title = '펫팜 한진 반품접수';
    fab.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:100000;'
      + 'width:56px;height:56px;border-radius:50%;border:none;cursor:pointer;'
      + 'background:#005BAC;color:#fff;display:flex;flex-direction:column;'
      + 'align-items:center;justify-content:center;gap:0;padding:0;'
      + 'box-shadow:0 4px 14px rgba(0,0,0,.35);'
      + 'transition:transform .2s ease,opacity .2s ease;'
      + 'font-size:10px;font-weight:bold;line-height:1.1';
    fab.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" '
      + 'stroke="#fff" stroke-width="1.8" stroke-linejoin="round">'
      + '<path d="M12 2.5 21 7v10l-9 4.5L3 17V7l9-4.5z"/>'
      + '<path d="M3 7l9 4.5L21 7M12 11.5V21.5M7.5 4.8l9 4.4"/></svg>'
      + '<span>한진</span>';
    document.body.appendChild(fab);
    box.style.transformOrigin = 'bottom right';
    box.style.transition = 'transform .25s ease,opacity .25s ease';
    let open = false;
    const setOpen = (v) => {
      open = v;
      box.style.transform = v ? 'scale(1)' : 'scale(.15)';
      box.style.opacity = v ? '1' : '0';
      box.style.pointerEvents = v ? 'auto' : 'none';
      fab.style.opacity = v ? '0' : '1';
      fab.style.pointerEvents = v ? 'none' : 'auto';
      fab.style.transform = v ? 'scale(.6)' : '';
    };
    fab.addEventListener('click', () => setOpen(true));
    setOpen(!!startOpen);
    return { setOpen, isOpen: () => open };
  }

  function buildPanel() {
    if (document.getElementById('pp-panel')) return;
    const box = document.createElement('div');
    box.id = 'pp-panel';
    box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:99999;width:320px;'
      + 'background:#fff;border:2px solid #333;border-radius:8px;padding:10px;'
      + 'font-size:13px;box-shadow:0 4px 16px rgba(0,0,0,.25)';
    box.innerHTML =
      '<div style="font-weight:bold;margin-bottom:6px">펫팜 한진 반품접수 v' + VERSION
      + '<button id="pp-collapse" title="접기" style="float:right">—</button></div>'
      + '<div style="color:#b00;margin-bottom:6px">구글시트 확인·작성은 스크립트 범위 밖입니다. '
      + '시트에서 이미 접수 여부를 확인한 뒤, 미접수 이름만 입력하세요.</div>'
      + '<textarea id="pp-names" rows="4" style="width:100%" placeholder="이름 입력 (줄바꿈으로 여러 명)"></textarea>'
      + '<div style="margin:6px 0">'
      + '<button id="pp-start" style="margin-right:6px">시작</button>'
      + '<button id="pp-stop" style="margin-right:6px">중지</button>'
      + '<button id="pp-debug">진단</button> '
      + '<span id="pp-status"></span></div>'
      + '<pre id="pp-log" style="height:110px;overflow:auto;background:#f5f5f5;padding:6px;white-space:pre-wrap"></pre>'
      + '<div style="font-weight:bold;margin:6px 0 2px">시트 작성용 줄</div>'
      + '<textarea id="pp-results" rows="4" style="width:100%" readonly></textarea>'
      + '<button id="pp-copy" style="margin-top:6px">복사</button> '
      + '<button id="pp-copy-log" style="margin-top:6px">로그 복사</button>';
    document.body.appendChild(box);
    const panelToggle = makeCollapsible(box, 'pp-fab', loadState().running);
    box.querySelector('#pp-collapse').addEventListener('click', () => panelToggle.setOpen(false));
    panelEls = {
      log: box.querySelector('#pp-log'),
      results: box.querySelector('#pp-results'),
      status: box.querySelector('#pp-status'),
    };
    box.querySelector('#pp-start').addEventListener('click', () => {
      const names = box.querySelector('#pp-names').value
        .split('\n').map((s) => s.trim()).filter(Boolean);
      if (!names.length) { alert('이름을 입력하세요.'); return; }
      panelToggle.setOpen(true);
      saveState({ running: true, stage: 'next', queue: names, current: null, results: [], logs: [] });
      log('시작: ' + names.join(', '));
      if (location.pathname.includes('article_list.php')) processNext();
      else location.href = CONFIG.boardUrl;
    });
    box.querySelector('#pp-stop').addEventListener('click', stopAll);
    box.querySelector('#pp-debug').addEventListener('click', () => {
      const rows = Array.from(document.querySelectorAll('tr'));
      log('진단: 행 ' + rows.length + '개, 주소 ' + location.pathname);
      rows.slice(0, 20).forEach((tr, i) => {
        const t = norm(tr.textContent).slice(0, 90);
        if (!t) return;
        const links = Array.from(tr.querySelectorAll('a,button,input')).map((a) =>
          (a.getAttribute('href') || a.getAttribute('onclick') || a.value || norm(a.textContent)).slice(0, 70)).join(' | ');
        log('행' + i + ': ' + t + ' || ' + links);
      });
    });
    box.querySelector('#pp-copy').addEventListener('click', async () => {
      if (await copyText(panelEls.results.value, panelEls.results)) log('시트 작성용 줄 복사됨');
    });
    box.querySelector('#pp-copy-log').addEventListener('click', async () => {
      if (await copyText(panelEls.log.textContent, null)) log('로그 복사됨');
    });
    renderPanel();
  }

  function buildHanjinStatus() {
    if (document.getElementById('pp-panel-h')) return;
    const st = loadState();
    const box = document.createElement('div');
    box.id = 'pp-panel-h';
    box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:99999;'
      + 'background:#fff;border:2px solid #333;border-radius:8px;padding:10px;font-size:13px';
    box.innerHTML = '<b>펫팜 반품접수 v' + VERSION + '</b> '
      + '<button id="pp-collapse-h" title="접기" style="float:right">—</button> '
      + '<span id="pp-current-h">' + (st.current ? st.current.name : '') + '</span> '
      + '<button id="pp-debug-h">진단</button> '
      + '<button id="pp-copy-log-h">로그 복사</button> '
      + '<button id="pp-stop-h">중지</button>'
      + '<pre id="pp-log-h" style="width:340px;height:140px;overflow:auto;background:#f5f5f5;white-space:pre-wrap"></pre>';
    document.body.appendChild(box);
    const hanjinToggle = makeCollapsible(box, 'pp-fab-h', loadState().running);
    box.querySelector('#pp-collapse-h').addEventListener('click', () => hanjinToggle.setOpen(false));
    const renderH = () => {
      const el = box.querySelector('#pp-log-h');
      if (el) {
        const cur = loadState();
        el.textContent = cur.logs.join('\n');
        el.scrollTop = el.scrollHeight;
        box.querySelector('#pp-current-h').textContent =
          cur.current ? cur.current.name : '';
      }
    };
    setInterval(renderH, 700);
    renderH();
    box.querySelector('#pp-debug-h').addEventListener('click', () => {
      log('한진 진단 모달 제목: ' + (visibleDialogTitles().join(' / ') || '(없음)'));
      log('한진 진단 단건입력 모달: ' + (danGeonModal() ? '찾음' : '못 찾음')
        + ', 주소검색 모달: ' + (addressModal() ? '찾음' : '못 찾음'));
      const modal = danGeonModal();
      if (modal) {
        const labels = Array.from(modal.querySelectorAll('label, td, th, span'))
          .filter((e) => isVisible(e)).map((e) => norm(e.textContent))
          .filter((t) => t && t.length <= 12);
        log('한진 진단 모달 라벨: ' + Array.from(new Set(labels)).slice(0, 50).join(' / '));
        const btns = Array.from(modal.querySelectorAll('button, a, input[type="button"]'))
          .filter((b) => isVisible(b)).map((b) => norm(b.textContent || b.value || '')).filter(Boolean);
        log('한진 진단 모달 버튼: ' + btns.slice(0, 30).join(' / '));
      }
    });
    box.querySelector('#pp-copy-log-h').addEventListener('click', async () => {
      await copyText(loadState().logs.join('\n'), null);
    });
    box.querySelector('#pp-stop-h').addEventListener('click', () => {
      stopAll();
      renderH();
    });
  }

  // ===== 진입점: 현재 페이지·단계에 따라 이어서 실행 =====
  function main() {
    const host = location.hostname;
    const st = loadState();
    if (host === 'gdadmin.petpharm.co.kr') {
      buildPanel();
      if (!st.running) return;
      if (st.stage === 'reply' && location.pathname.includes('article_write.php')) {
        doReply();
      } else if (st.stage === 'reply-saving') {
        if (location.pathname.includes('article_write.php')) {
          // 저장 클릭 후에도 답변 화면에 머물러 있음: 검증 실패 가능성, 자동 재시도하지 않음
          fail('답변 저장 후에도 답변 화면에 머물러 있어 중단합니다. 저장 여부를 확인하세요.');
        } else {
          const st2 = loadState();
          st2.stage = 'hanjin';
          saveState(st2);
          log((st2.current ? st2.current.name : '') + ': 답변 저장 후 이동 확인 → 한진으로 이동');
          location.href = CONFIG.hanjinUrl;
        }
      } else if (st.stage === 'next' || st.stage === 'prepare') {
        if (location.pathname.includes('article_list.php')) processNext();
        else location.href = CONFIG.boardUrl;
      } else if (st.stage === 'hanjin') {
        location.href = CONFIG.hanjinUrl;
      } else if (st.stage === 'sheet') {
        location.href = CONFIG.sheetUrl;
      }
    } else if (host === 'focus.hanjin.com') {
      buildHanjinStatus();
      if (st.running && st.stage === 'hanjin') doHanjin();
    } else if (host === 'docs.google.com') {
      if (st.running && st.stage === 'sheet') doSheet();
    }
  }

  main();
