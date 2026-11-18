/**
 * 🗄️⚡ QueryRay Doctor — Interactive Frontend Workbench
 */

(() => {
  'use strict';

  const state = {
    domains: [],
    cases: [],
    activeCaseId: null,
    meta: {},
    schema: { tables: [], edges: [], auditFindings: [] },
    diagnosis: null,
    selectedCandidateIdx: 0,
    activeDialect: 'postgres',
    lastMigration: null
  };

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, color = '#38bdf8') {
    const area = document.getElementById('toastArea');
    const el = document.createElement('div');
    el.className = 'toast';
    el.style.borderLeftColor = color;
    el.textContent = msg;
    area.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
      body:
        options.body && typeof options.body === 'object'
          ? JSON.stringify(options.body)
          : options.body
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  // ==========================================================================
  // 1. BOOTSTRAP & TELEMETRY HEADER
  // ==========================================================================

  async function bootstrap() {
    const boot = await api('/api/bootstrap');
    state.domains = boot.domains || [];
    state.cases = boot.cases || [];
    state.meta = boot.meta || {};
    state.schema = boot.schema || { tables: [], edges: [], auditFindings: [] };

    renderHeaderAndSchemaViews();
    renderCaseSidebar();
    populateSeederSelect();

    if (state.cases.length > 0) {
      state.activeCaseId = state.cases[0].id;
      document.getElementById('sqlEditor').value = state.cases[0].sql;
      renderCaseSidebar();
      await runDiagnoseCurrentSql();
    }
  }

  function renderHeaderAndSchemaViews() {
    document.getElementById('hdrDbTitle').textContent = state.meta.title || 'SQLite Lab';
    document.getElementById('hdrTotalRows').textContent = Number(
      state.meta.totalRows || 0
    ).toLocaleString('vi-VN');
    document.getElementById('hdrDbSize').textContent = `${state.meta.fileSizeMb ?? 0} MB`;
    document.getElementById('hdrSchemaScore').textContent = `${state.meta.schemaScore ?? 100}/100`;

    const findingsCount = (state.schema.auditFindings || []).length;
    document.getElementById('pillAuditCount').textContent = findingsCount;
    document.getElementById('auditScoreBadge').textContent = `${state.schema.schemaScore ?? 100}/100`;

    renderSchemaMiniCheatsheet();
    renderErDiagram();
    renderSchemaAuditList();
  }

  // ==========================================================================
  // 2. SIDEBAR CA BỆNH & TRA CỨU NHANH BẢNG
  // ==========================================================================

  function renderCaseSidebar() {
    const box = document.getElementById('caseList');
    box.innerHTML = state.cases
      .map(
        (c) => `
      <div class="case-item ${state.activeCaseId === c.id ? 'active' : ''}" data-case-id="${esc(c.id)}">
        <div class="ci-title">${esc(c.title)}</div>
        <span class="ci-badge">${esc(c.badge)}</span>
      </div>
    `
      )
      .join('');

    box.querySelectorAll('[data-case-id]').forEach((el) => {
      el.addEventListener('click', async () => {
        const chosen = state.cases.find((c) => c.id === el.dataset.caseId);
        if (!chosen) return;
        state.activeCaseId = chosen.id;
        renderCaseSidebar();

        // Nếu ca bệnh thuộc domain khác với domain hiện tại, tự động nạp đúng domain
        if (state.meta.sourceType === 'vn_seed' && state.meta.domainId !== chosen.domain) {
          toast(`Đang nạp mô hình ${chosen.domain} cho ca bệnh...`);
          const sRes = await api('/api/seed', {
            method: 'POST',
            body: { domainId: chosen.domain, rowCount: 100000 }
          });
          state.meta = sRes.meta;
          state.schema = sRes.schema;
          renderHeaderAndSchemaViews();
        }

        document.getElementById('sqlEditor').value = chosen.sql;
        document.getElementById('benchmarkResultBox').classList.add('hidden');
        await runDiagnoseCurrentSql();
      });
    });
  }

  function renderSchemaMiniCheatsheet() {
    const tree = document.getElementById('schemaMiniTree');
    tree.innerHTML = (state.schema.tables || [])
      .map(
        (t) => `
      <div class="mini-tbl">
        <div class="mini-tbl-head">
          <span>📋 ${esc(t.name)}</span>
          <span>${Number(t.rowCount || 0).toLocaleString('vi-VN')} dòng</span>
        </div>
        ${(t.columns || [])
          .map((c) => {
            const icons = [
              c.pk ? '🔑' : '',
              c.fk ? '🔗' : '',
              c.isIndexedLead && !c.pk ? '⚡' : '',
              c.isPii ? '🛡️' : ''
            ]
              .filter(Boolean)
              .join('');
            return `<div class="mini-col-row"><span>${icons} ${esc(c.name)}</span><span>${esc(
              c.type
            )}</span></div>`;
          })
          .join('')}
      </div>
    `
      )
      .join('');
  }

  // ==========================================================================
  // 3. CHỤP X-QUANG CÂU SQL, CÂY EXPLAIN & GỢI Ý INDEX ESR
  // ==========================================================================

  function renderPlanTreeNodes(nodes, depth = 0) {
    if (!nodes || !nodes.length) return '';
    return nodes
      .map(
        (n) => `
      <div class="plan-node ${esc(n.severity)}" style="margin-left:${depth * 18}px">
        <span class="pn-badge">[${esc(n.badge)}]</span>
        <span>${esc(n.detail)}</span>
      </div>
      ${renderPlanTreeNodes(n.children, depth + 1)}
    `
      )
      .join('');
  }

  async function runDiagnoseCurrentSql() {
    const sql = document.getElementById('sqlEditor').value.trim();
    if (!sql) return;

    try {
      const res = await api('/api/diagnose', {
        method: 'POST',
        body: { sql, runPreview: true }
      });

      state.diagnosis = res.diagnosis;
      const diag = res.diagnosis;
      const prev = res.executionPreview;

      const hChip = document.getElementById('queryHealthChip');
      hChip.textContent = `Sức khỏe SQL: ${diag.overallHealth}/100`;
      hChip.style.color =
        diag.overallHealth >= 80 ? '#34d399' : diag.overallHealth >= 55 ? '#fbbf24' : '#f87171';

      document.getElementById('previewLatencyTag').textContent = prev
        ? `Thực thi: ${prev.medianMs} ms`
        : '-- ms';

      // Auto-Rewrite Banner
      const rwBanner = document.getElementById('rewriteBanner');
      if (diag.antiPatterns?.hasAutoRewrite && diag.antiPatterns.rewrittenSql) {
        rwBanner.classList.remove('hidden');
        document.getElementById('rewrittenSqlPreview').textContent = diag.antiPatterns.rewrittenSql;
      } else {
        rwBanner.classList.add('hidden');
      }

      // EXPLAIN Tree
      document.getElementById('explainTreeContainer').innerHTML =
        renderPlanTreeNodes(diag.plan?.tree || []) ||
        '<div class="muted-desc">Không có bước thực thi nào.</div>';

      // Anti-Patterns
      const issues = diag.antiPatterns?.issues || [];
      document.getElementById('antiPatternCountTag').textContent = `${issues.length} phát hiện`;
      const issueEl = document.getElementById('antiPatternList');
      if (!issues.length) {
        issueEl.innerHTML = `<div class="muted-desc" style="color:#34d399">✅ Tuyệt vời! Câu truy vấn chuẩn mực, không phát hiện bẫy Anti-Pattern nào.</div>`;
      } else {
        issueEl.innerHTML = issues
          .map(
            (it) => `
          <div class="issue-card ${esc(it.severity)}">
            <strong>[${esc(it.severity)}] ${esc(it.title)}</strong>
            <p>${esc(it.explanation)}</p>
          </div>
        `
          )
          .join('');
      }

      // Result Preview Rows
      renderPreviewTable(prev);

      // Index Candidates
      renderIndexCandidates(diag.indexCandidates || []);
    } catch (err) {
      toast(`Lỗi SQL: ${err.message}`, '#ef4444');
    }
  }

  function renderPreviewTable(prev) {
    const wrap = document.getElementById('resultPreviewWrap');
    const lbl = document.getElementById('previewRowCountLbl');
    if (!prev || !prev.columns?.length) {
      lbl.textContent = '0 dòng';
      wrap.innerHTML = `<div style="padding:12px;font-size:12px;color:#8fa3c7">Truy vấn trả về 0 bản ghi.</div>`;
      return;
    }
    lbl.textContent = `Trả về ${prev.rowCount} dòng (hiển thị tối đa 25)`;
    wrap.innerHTML = `
      <table class="res-table">
        <thead>
          <tr>${prev.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
        </thead>
        <tbody>
          ${prev.sampleRows
            .map(
              (r) =>
                `<tr>${prev.columns.map((c) => `<td>${esc(r[c])}</td>`).join('')}</tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;
  }

  function renderIndexCandidates(candidates) {
    const box = document.getElementById('indexCandidateList');
    const ddlBox = document.getElementById('benchIndexDdl');

    if (!candidates.length) {
      box.innerHTML = `<div class="muted-desc" style="color:#34d399">🎉 Các cột lọc của truy vấn này đã có sẵn Index tối ưu (hoặc tìm theo Primary Key)! Bạn vẫn có thể tự gõ <code>CREATE INDEX</code> bên dưới để thử nghiệm.</div>`;
      ddlBox.value = '';
      return;
    }

    state.selectedCandidateIdx = 0;
    ddlBox.value = candidates[0].ddl;
    document.getElementById('migSourceDdl').value = candidates[0].ddl;

    box.innerHTML = candidates
      .map(
        (c, idx) => `
      <div class="cand-card ${idx === 0 ? 'selected' : ''}" data-cand-idx="${idx}">
        <div class="cand-badge">💡 Đề xuất #${idx + 1}: ${esc(c.badge)}</div>
        <div class="cand-ddl">${esc(c.ddl)}</div>
        <div class="cand-rat">${esc(c.rationale)}</div>
      </div>
    `
      )
      .join('');

    box.querySelectorAll('[data-cand-idx]').forEach((card) => {
      card.addEventListener('click', () => {
        box.querySelectorAll('.cand-card').forEach((el) => el.classList.remove('selected'));
        card.classList.add('selected');
        const chosen = candidates[Number(card.dataset.candIdx)];
        if (chosen) {
          ddlBox.value = chosen.ddl;
          document.getElementById('migSourceDdl').value = chosen.ddl;
        }
      });
    });
  }

  // ==========================================================================
  // 4. PHÒNG ĐUA TỐC ĐỘ GIẢ LẬP TRƯỚC / SAU (BENCHMARK ARENA)
  // ==========================================================================

  async function executeBenchmark(keepIndexApplied = false) {
    const originalSql = document.getElementById('sqlEditor').value.trim();
    const indexDdl = document.getElementById('benchIndexDdl').value.trim();
    const optimizedSql = state.diagnosis?.antiPatterns?.rewrittenSql || null;

    if (!originalSql) return;
    if (!indexDdl && !optimizedSql) {
      toast('Hãy chọn hoặc nhập một lệnh CREATE INDEX để chạy so sánh!', '#f59e0b');
      return;
    }

    try {
      const res = await api('/api/benchmark', {
        method: 'POST',
        body: {
          originalSql,
          optimizedSql,
          indexDdl,
          keepIndexApplied,
          iterations: 3
        }
      });

      const b = res.benchmark;
      const arena = document.getElementById('benchmarkResultBox');
      arena.classList.remove('hidden');

      const maxMs = Math.max(b.before.medianMs, b.after.medianMs, 0.01);
      const beforeWidth = Math.max(4, Math.round((b.before.medianMs / maxMs) * 100));
      const afterWidth = Math.max(2, Math.round((b.after.medianMs / maxMs) * 100));

      arena.innerHTML = `
        <div class="speedup-hero">
          <div>
            <div style="font-size:11.5px;color:#a7f3d0">KẾT QUẢ ĐUA TỐC ĐỘ TRỰC TIẾP (${
              keepIndexApplied ? 'Đã lưu Index vào Lab DB' : 'Giả lập What-If an toàn'
            })</div>
            <div style="font-size:12px;color:#cbd5e1;margin-top:2px">
              Giảm <strong>${b.latencySavedPct}%</strong> độ trễ · Khớp kết quả: ${
        b.rowCountParity ? '✅ 100% (' + b.after.rowCount + ' dòng)' : '⚠️ Khác biệt (do LIMIT/Rewrite)'
      }
            </div>
          </div>
          <div class="speedup-num">⚡ ${b.speedupFactor}x NHANH HƠN</div>
        </div>

        <div class="race-bars">
          <div class="race-row">
            <div style="display:flex;justify-content:space-between">
              <span>🐢 Trước tối ưu (Baseline)</span>
              <strong>${b.before.medianMs} ms</strong>
            </div>
            <div class="race-track"><div class="race-fill before" style="width:${beforeWidth}%"></div></div>
          </div>
          <div class="race-row">
            <div style="display:flex;justify-content:space-between">
              <span>🚀 Sau tối ưu (Index${optimizedSql ? ' + SARGable SQL' : ''})</span>
              <strong style="color:#34d399">${b.after.medianMs} ms</strong>
            </div>
            <div class="race-track"><div class="race-fill after" style="width:${afterWidth}%"></div></div>
          </div>
        </div>

        <div style="font-size:11.5px;color:#94a3b8;display:flex;gap:16px;flex-wrap:wrap">
          <span>⏱️ Thời gian dựng Index: <strong>${b.indexBuildMs} ms</strong></span>
          <span>💾 Dung lượng Index tăng thêm: <strong>+${b.indexFootprintKb.toLocaleString('vi-VN')} KB</strong></span>
        </div>

        <div>
          <div style="font-size:11.5px;font-weight:700;margin-bottom:5px;color:#67e8f9">
            🌳 Kế hoạch thực thi MỚI sau khi có Index:
          </div>
          ${renderPlanTreeNodes(b.after.plan?.tree || [])}
        </div>
      `;

      document.getElementById('migSourceDdl').value = indexDdl;

      if (keepIndexApplied && res.schema) {
        state.schema = res.schema;
        state.meta = res.meta || state.meta;
        renderHeaderAndSchemaViews();
        await runDiagnoseCurrentSql();
        toast('📌 Đã đánh Index thật vào Database phòng Lab!', '#10b981');
      }
    } catch (err) {
      toast(`Lỗi Benchmark: ${err.message}`, '#ef4444');
    }
  }

  // ==========================================================================
  // 5. SƠ ĐỒ ER TƯƠNG TÁC & KIỂM TOÁN SCHEMA 4 TRỤC
  // ==========================================================================

  function renderErEdges() {
    const svg = document.getElementById('erEdgesSvg');
    const tblMap = new Map((state.schema.tables || []).map((t) => [t.name, t]));
    const paths = [];

    for (const edge of state.schema.edges || []) {
      const fromT = tblMap.get(edge.fromTable);
      const toT = tblMap.get(edge.toTable);
      if (!fromT || !toT) continue;

      const x1 = fromT.x + 290;
      const y1 = fromT.y + 42;
      const x2 = toT.x;
      const y2 = toT.y + 42;
      const dx = Math.max(60, Math.abs(x2 - x1) * 0.45);
      const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

      paths.push(`
        <path d="${d}" fill="none" stroke="#38bdf8" stroke-width="2" stroke-dasharray="5 3" opacity="0.8" />
        <circle cx="${x1}" cy="${y1}" r="4" fill="#f59e0b" />
        <circle cx="${x2}" cy="${y2}" r="4" fill="#10b981" />
      `);
    }
    svg.innerHTML = paths.join('');
  }

  function renderErDiagram() {
    const layer = document.getElementById('erNodesLayer');
    layer.innerHTML = '';

    for (const tbl of state.schema.tables || []) {
      const card = document.createElement('div');
      card.className = 'er-table-card';
      card.style.left = `${tbl.x}px`;
      card.style.top = `${tbl.y}px`;

      card.innerHTML = `
        <div class="er-tbl-head">
          <span>🗂️ ${esc(tbl.name)}</span>
          <span style="font-size:11px;color:#67e8f9">${Number(tbl.rowCount || 0).toLocaleString(
            'vi-VN'
          )} dòng</span>
        </div>
        <div class="er-col-list">
          ${(tbl.columns || [])
            .map((c) => {
              const tags = [];
              if (c.pk) tags.push('<span style="color:#fbbf24">PK</span>');
              if (c.fk) tags.push(`<span style="color:#38bdf8">FK➔${esc(c.fk.refTable)}</span>`);
              if (c.isIndexedLead && !c.pk) tags.push('<span style="color:#34d399">IDX</span>');
              if (c.isPii) tags.push('<span style="color:#c084fc">PII</span>');
              return `
              <div class="er-col-item">
                <span>${esc(c.name)} <small style="color:#64748b">${esc(c.type)}</small></span>
                <span>${tags.join(' ')}</span>
              </div>
            `;
            })
            .join('')}
        </div>
      `;

      // Kéo thả thẻ bảng trên sơ đồ ER
      card.addEventListener('mousedown', (ev) => {
        const sx = ev.clientX;
        const sy = ev.clientY;
        const ox = tbl.x;
        const oy = tbl.y;
        const onMove = (me) => {
          tbl.x = Math.max(15, ox + (me.clientX - sx));
          tbl.y = Math.max(15, oy + (me.clientY - sy));
          card.style.left = `${tbl.x}px`;
          card.style.top = `${tbl.y}px`;
          renderErEdges();
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });

      layer.appendChild(card);
    }

    renderErEdges();
  }

  function renderSchemaAuditList() {
    const box = document.getElementById('schemaAuditList');
    const list = state.schema.auditFindings || [];
    if (!list.length) {
      box.innerHTML = `<div class="muted-desc" style="color:#34d399">✅ Schema đạt điểm tuyệt đối, không phát hiện Khóa ngoại mồ côi Index hay Index trùng lặp!</div>`;
      return;
    }

    box.innerHTML = list
      .map((f) => {
        const canOneClickFix = /^(CREATE|DROP)\s+INDEX/i.test(f.fixSql || '');
        return `
        <div class="issue-card ${esc(f.severity)}">
          <strong>[${esc(f.category)}] ${esc(f.title)}</strong>
          <p>${esc(f.detail)}</p>
          <div style="margin-top:6px;display:flex;justify-content:space-between;align-items:center;gap:8px">
            <code style="font-size:11px;color:#fde68a">${esc(f.fixSql)}</code>
            ${
              canOneClickFix
                ? `<button class="btn btn-emerald" style="padding:3px 9px;font-size:11px;flex-shrink:0" data-fix-ddl="${esc(
                    f.fixSql
                  )}">⚡ Xử lý 1-Click</button>`
                : ''
            }
          </div>
        </div>
      `;
      })
      .join('');

    box.querySelectorAll('[data-fix-ddl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const res = await api('/api/schema/apply-ddl', {
          method: 'POST',
          body: { ddl: btn.dataset.fixDdl }
        });
        state.schema = res.schema;
        state.meta = res.meta;
        renderHeaderAndSchemaViews();
        toast('✅ Đã thực thi tối ưu Schema trực tiếp trên DB!', '#10b981');
      });
    });
  }

  // ==========================================================================
  // 6. SEEDER 500K DÒNG VN, UPLOAD DB & MIGRATION GENERATOR
  // ==========================================================================

  function populateSeederSelect() {
    const sel = document.getElementById('seedDomainSelect');
    sel.innerHTML = state.domains
      .map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`)
      .join('');
  }

  async function triggerSeed(domainId, rowCount) {
    const logEl = document.getElementById('seedResultLog');
    logEl.textContent = `⏳ Đang bơm ${Number(rowCount).toLocaleString('vi-VN')} dòng giao dịch chính bằng C++ Batching...`;

    const res = await api('/api/seed', {
      method: 'POST',
      body: { domainId, rowCount }
    });

    state.meta = res.meta;
    state.schema = res.schema;
    renderHeaderAndSchemaViews();

    const st = res.seedStats;
    logEl.textContent =
      `✅ HOÀN TẤT BƠM DỮ LIỆU SIÊU TỐC!\n` +
      `• Mô hình: ${st.domainName}\n` +
      `• Bảng chính (${st.primaryTable}): ${st.primaryRowCount.toLocaleString('vi-VN')} dòng\n` +
      `• Tổng cộng toàn bộ các bảng liên kết: ${st.totalRowsAcrossTables.toLocaleString('vi-VN')} bản ghi\n` +
      `• Thời gian thực thi: ${st.elapsedMs} ms (~${st.rowsPerSec.toLocaleString('vi-VN')} dòng/giây)`;

    if (res.suggestedSql) {
      document.getElementById('sqlEditor').value = res.suggestedSql;
      await runDiagnoseCurrentSql();
    }

    toast(
      `🚀 Đã nạp ${st.totalRowsAcrossTables.toLocaleString('vi-VN')} bản ghi trong ${st.elapsedMs}ms!`,
      '#10b981'
    );
  }

  async function refreshMigrationPreview() {
    const ddl =
      document.getElementById('migSourceDdl').value.trim() ||
      document.getElementById('benchIndexDdl').value.trim() ||
      'CREATE INDEX idx_orders_status_prov_esr ON orders(status, province, total_amount DESC, created_at);';
    document.getElementById('migSourceDdl').value = ddl;

    const note = document.getElementById('migNoteInput').value.trim();
    const res = await api('/api/migration', {
      method: 'POST',
      body: { indexDdl: ddl, dialect: state.activeDialect, note }
    });
    state.lastMigration = res.migration;
    document.getElementById('migFileNameTitle').textContent = `📄 ${res.migration.fileName}`;
    document.getElementById('migCodeOutput').textContent = res.migration.combinedSql;
  }

  // ==========================================================================
  // 7. GẮN KẾT SỰ KIỆN GIAO DIỆN
  // ==========================================================================

  function bindEvents() {
    document.querySelectorAll('.nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.nav-tab').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-view').forEach((v) => v.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById(`tab-${tab.dataset.tab}`).classList.add('active');
        if (tab.dataset.tab === 'migration') refreshMigrationPreview();
      });
    });

    document.getElementById('btnDiagnoseSql').addEventListener('click', runDiagnoseCurrentSql);
    document.getElementById('sqlEditor').addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        runDiagnoseCurrentSql();
      }
    });

    document.getElementById('btnApplyRewrite').addEventListener('click', async () => {
      const rw = state.diagnosis?.antiPatterns?.rewrittenSql;
      if (!rw) return;
      document.getElementById('sqlEditor').value = rw;
      await runDiagnoseCurrentSql();
      toast('⚡ Đã thay bằng câu truy vấn chuẩn SARGable!', '#10b981');
    });

    document
      .getElementById('btnRunWhatIfBench')
      .addEventListener('click', () => executeBenchmark(false));
    document
      .getElementById('btnApplyIndexPermanent')
      .addEventListener('click', () => executeBenchmark(true));

    document.getElementById('btnSendToMigration').addEventListener('click', () => {
      document.getElementById('migSourceDdl').value =
        document.getElementById('benchIndexDdl').value.trim();
      document.querySelector('.nav-tab[data-tab="migration"]').click();
    });

    document.getElementById('btnQuickPump500k').addEventListener('click', async () => {
      await triggerSeed(state.meta.domainId || 'vn_ecommerce', 300000);
    });

    document.getElementById('btnResetErLayout').addEventListener('click', () => {
      (state.schema.tables || []).forEach((t, idx) => {
        t.x = 70 + (idx % 2) * 430;
        t.y = 55 + Math.floor(idx / 2) * 285;
      });
      renderErDiagram();
    });

    // Seeder Slider & Presets
    const slider = document.getElementById('seedRowSlider');
    const rowLbl = document.getElementById('seedRowLabel');
    slider.addEventListener('input', () => {
      rowLbl.textContent = `${Number(slider.value).toLocaleString('vi-VN')} dòng`;
    });

    document.querySelectorAll('[data-rows]').forEach((btn) => {
      btn.addEventListener('click', () => {
        slider.value = btn.dataset.rows;
        rowLbl.textContent = `${Number(slider.value).toLocaleString('vi-VN')} dòng`;
      });
    });

    document.getElementById('btnExecuteSeed').addEventListener('click', () => {
      const dom = document.getElementById('seedDomainSelect').value;
      triggerSeed(dom, Number(slider.value));
    });

    // Upload Custom .sqlite / .db / .sql
    const dz = document.getElementById('dbUploadDropzone');
    const inp = document.getElementById('dbFileInput');
    document.getElementById('btnPickDbFile').addEventListener('click', () => inp.click());

    const handleUploadFile = async (file) => {
      const logBox = document.getElementById('uploadDbResultLog');
      logBox.textContent = `⏳ Đang phân tích cấu trúc "${file.name}"...`;
      const base64Data = await new Promise((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.readAsDataURL(file);
      });
      try {
        const res = await api('/api/upload-db', {
          method: 'POST',
          body: { fileName: file.name, base64Data }
        });
        state.meta = res.meta;
        state.schema = res.schema;
        renderHeaderAndSchemaViews();
        if (res.suggestedSql) {
          document.getElementById('sqlEditor').value = res.suggestedSql;
          await runDiagnoseCurrentSql();
        }
        logBox.textContent =
          `✅ Nạp thành công "${file.name}"!\n` +
          `• Số bảng phát hiện: ${res.schema.tableCount}\n` +
          `• Tổng bản ghi: ${res.schema.totalRows.toLocaleString('vi-VN')}\n` +
          `• Điểm sức khỏe Schema: ${res.schema.schemaScore}/100`;
        toast(`📂 Đã mở Database "${file.name}"!`, '#10b981');
      } catch (err) {
        logBox.textContent = `❌ Lỗi: ${err.message}`;
        toast(err.message, '#ef4444');
      }
    };

    inp.addEventListener('change', () => {
      if (inp.files?.[0]) handleUploadFile(inp.files[0]);
      inp.value = '';
    });
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('dragover');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files?.[0]) handleUploadFile(e.dataTransfer.files[0]);
    });

    // Migration Generator
    document.querySelectorAll('[data-dialect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-dialect]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.activeDialect = btn.dataset.dialect;
        refreshMigrationPreview();
      });
    });

    document.getElementById('btnGenerateMig').addEventListener('click', refreshMigrationPreview);
    document.getElementById('btnCopyMig').addEventListener('click', () => {
      const code = document.getElementById('migCodeOutput').textContent;
      navigator.clipboard?.writeText(code);
      toast('📋 Đã copy kịch bản Migration vào Clipboard!', '#10b981');
    });
    document.getElementById('btnDownloadMig').addEventListener('click', () => {
      if (!state.lastMigration) return;
      const blob = new Blob([state.lastMigration.combinedSql], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = state.lastMigration.fileName;
      a.click();
    });
  }

  bindEvents();
  bootstrap().catch((err) => toast(`Lỗi khởi động: ${err.message}`, '#ef4444'));
})();
