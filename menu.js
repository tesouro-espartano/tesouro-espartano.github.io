(() => {
  'use strict';

  const API_URL = 'https://economia-espartana.onrender.com';

  const STORAGE_KEYS = {
    session: 'tme_session',
    token: 'tme_token',
    username: 'tme_username',
  };

  const CURRENCY = {
    name: 'dracma-real',
    plural: 'dracmas-reais',
    symbol: 'Dρ',
  };

  const AVAILABLE_OWNERS = new Set([
    '',
    'Tesouro Espartano',
    'Coroa de Esparta',
    '@Tesouro Monetário Espartano',
  ]);

  const MOCK_DATA = {
    cidadaos: ['Leonidas', 'Gorgo', 'Brasidas', 'Lisandro', 'Pausanias', 'Aegis'],
  };

  const loggedUserEl = document.getElementById('logged-user');
  const balanceEl = document.getElementById('user-balance');
  const actionButtons = document.querySelectorAll('.menu-btn[data-action], .rail-btn[data-action], .hotspot-btn[data-action], .cart-fab[data-action]');
  const btnLogout = document.getElementById('btn-logout');
  const btnMap = document.getElementById('btn-map');
  const btnAdmin = document.getElementById('btn-admin');

  const modalBackdrop = document.getElementById('modal-backdrop');
  const modalKicker = document.getElementById('modal-kicker');
  const modalTitle = document.getElementById('modal-title');
  const modalBody = document.getElementById('modal-body');
  const modalFeedback = document.getElementById('modal-feedback');
  const modalClose = document.getElementById('modal-close');

  let currentUsername = '';
  let currentRole = 'cidadao';
  let currentModalAction = null;

  function h(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([key, value]) => {
      if (value === null || value === undefined || value === false) return;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'text') {
        node.textContent = value;
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    });
    children.flat().forEach((child) => {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function formatDateBR(raw) {
    if (!raw) return '';
    const d = new Date(String(raw).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return String(raw);
    return d.toLocaleString('pt-BR', { timeZone: 'America/Bahia' });
  }

  function formatDracma(value) {
    const num = Number(value) || 0;
    return `${CURRENCY.symbol} ${new Intl.NumberFormat('pt-BR').format(num)}`;
  }

  function formatAdPrice(price) {
    if (price === null || price === undefined || price === '') return 'A combinar';
    return formatDracma(price);
  }

  function updateUserUI(username) {
    if (loggedUserEl) loggedUserEl.textContent = username || '—';
  }

  function updateBalanceUI(balance) {
    if (!balanceEl) return;
    const formatted = new Intl.NumberFormat('pt-BR').format(Number(balance) || 0);
    balanceEl.textContent = `${CURRENCY.symbol} ${formatted}`;
  }

  function getToken() {
    const direct = localStorage.getItem(STORAGE_KEYS.token);
    if (direct) return direct;
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.session);
      const session = raw ? JSON.parse(raw) : null;
      return session && session.token ? session.token : '';
    } catch {
      return '';
    }
  }

  function getUsuarioLogado() {
    const direct = localStorage.getItem(STORAGE_KEYS.username);
    if (direct) return direct;
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.session);
      const session = raw ? JSON.parse(raw) : null;
      return session && (session.username || session.user) ? (session.username || session.user) : '';
    } catch {
      return '';
    }
  }

  function clearSessionAndRedirect() {
    localStorage.removeItem(STORAGE_KEYS.session);
    localStorage.removeItem(STORAGE_KEYS.token);
    localStorage.removeItem(STORAGE_KEYS.username);
    window.location.href = './index.html';
  }

  async function apiFetch(path, options = {}) {
    const token = getToken();
    if (!token) {
      clearSessionAndRedirect();
      const err = new Error('Sessão expirada.');
      err.status = 401;
      throw err;
    }

    const headers = {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`,
    };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${API_URL}${path}`, { ...options, headers });

    if (res.status === 401) {
      clearSessionAndRedirect();
      const err = new Error('Sessão expirada. Faça login novamente.');
      err.status = 401;
      throw err;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Erro ao processar requisição.');
      err.status = res.status;
      throw err;
    }

    return data;
  }

  async function getSaldo() {
    const data = await apiFetch('/api/me');
    const user = data.user || {};
    if (user.username) {
      currentUsername = user.username;
      localStorage.setItem(STORAGE_KEYS.username, user.username);
      updateUserUI(user.username);
    }
    currentRole = user.role || 'cidadao';
    if (btnAdmin) {
      btnAdmin.hidden = user.role !== 'admin';
    }
    return {
      saldo: Number(user.balance) || 0,
      role: currentRole,
      moeda: data.moeda || CURRENCY.name,
      simbolo: data.simbolo || CURRENCY.symbol,
    };
  }

  async function enviarTransacao(tipo, payload) {
    try {
      if (tipo === 'transferir') {
        const data = await apiFetch('/api/transfer', {
          method: 'POST',
          body: JSON.stringify({
            receiver: payload.destinatario,
            amount: payload.valor,
            description: payload.nota || '',
          }),
        });
        updateBalanceUI(data.balance);
        const protocolo = data.transaction ? `AS-${data.transaction.id}` : 'OK';
        const taxInfo =
          data.tax_amount > 0
            ? ` Taxa imperial (${data.tax_rate}%): ${formatDracma(data.tax_amount)}. Líquido: ${formatDracma(data.net_amount)}.`
            : '';
        return {
          ok: true,
          protocolo,
          message: `Transferência concluída (${protocolo}).${taxInfo} Saldo atualizado: ${formatDracma(data.balance)}.`,
        };
      }

      if (tipo === 'comprar') {
        const data = await apiFetch('/api/properties/buy', {
          method: 'POST',
          body: JSON.stringify({ propertyId: payload.propertyId }),
        });
        updateBalanceUI(data.balance);
        const protocolo = data.transaction ? `AS-${data.transaction.id}` : 'OK';
        return {
          ok: true,
          protocolo,
          message: `${data.property.name} adquirida (${protocolo}). Saldo atualizado: ${formatDracma(data.balance)}.`,
        };
      }

      return { ok: true, message: 'Ação registrada.' };
    } catch (err) {
      if (err.status === 401) throw err;
      return { ok: false, message: err.message || 'Erro ao enviar transação.' };
    }
  }

  function setFeedback(text, kind = 'info') {
    if (!modalFeedback) return;
    modalFeedback.textContent = text;
    modalFeedback.className = 'modal-feedback';
    if (text && kind) modalFeedback.classList.add(`is-${kind}`);
  }

  function clearFeedback() {
    setFeedback('', '');
  }

  // ==================== DETALHES DO ANÚNCIO (ESTILO NOTÍCIA) ====================

  function openAdDetail(anuncio, onBack) {
    modalKicker.textContent = `Mural da Ágora · ${anuncio.category || 'Geral'}`;
    modalTitle.textContent = anuncio.title;
    modalBody.replaceChildren();
    clearFeedback();

    const linkedLabel = anuncio.property_name
      ? `Propriedade vinculada: ${anuncio.property_name} (${anuncio.property_location || ''})`
      : anuncio.inventory_item_name
      ? `Item vinculado: ${anuncio.item_quantity || 1}x ${anuncio.inventory_item_name}`
      : 'Anúncio livre (sem transferência automática vinculada)';

    const isOwner = String(anuncio.author || '').toLowerCase() === String(currentUsername || '').toLowerCase();
    const canBuy = !isOwner && anuncio.price !== null && Number(anuncio.price) > 0;

    const actionRow = h('div', { style: 'display:flex; flex-wrap:wrap; gap:0.55rem; justify-content:space-between; align-items:center;' });
    const backBtn = h(
      'button',
      { type: 'button', class: 'action-btn action-btn--sm action-btn--ghost', onClick: onBack },
      '← Voltar'
    );
    actionRow.appendChild(backBtn);

    if (canBuy) {
      const buyBtn = h(
        'button',
        {
          type: 'button',
          class: 'action-btn action-btn--sm',
          onClick: async () => {
            buyBtn.disabled = true;
            setFeedback('Liquidando compra e transferindo posse...', 'info');
            try {
              const res = await apiFetch(`/api/mural/${anuncio.id}/buy`, { method: 'POST' });
              updateBalanceUI(res.balance);
              const note = res.transfer_note ? ` (${res.transfer_note})` : '';
              setFeedback(`Compra concluída${note}! Saldo: ${formatDracma(res.balance)}.`, 'success');
              buyBtn.textContent = 'Comprado ✓';
            } catch (err) {
              if (err.status !== 401) {
                setFeedback(err.message || 'Erro ao comprar anúncio.', 'error');
                buyBtn.disabled = false;
              }
            }
          },
        },
        `Comprar por ${formatDracma(anuncio.price)}`
      );
      actionRow.appendChild(buyBtn);
    }

    const fullText = (anuncio.details && anuncio.details.trim())
      ? anuncio.details.trim()
      : (anuncio.description || 'Sem descrição adicional.');

    modalBody.appendChild(
      h(
        'article',
        { class: 'ad-detail-article' },
        h(
          'div',
          { class: 'ad-detail-meta' },
          h('span', {}, `Vendedor: @${anuncio.author}`),
          h('span', {}, `Preço: ${formatAdPrice(anuncio.price)}`),
          anuncio.created_at ? h('span', {}, `Publicado em: ${formatDateBR(anuncio.created_at)}`) : null
        ),
        h('span', { class: 'tag tag--estavel' }, linkedLabel),
        h('p', { class: 'modal-note' }, anuncio.description || ''),
        h('div', { class: 'ad-detail-body' }, fullText),
        actionRow
      )
    );
  }

  // ==================== INVENTÁRIO ====================

  async function renderInventario() {
    modalBody.appendChild(h('p', { class: 'modal-note' }, 'Carregando seu inventário imperial...'));

    try {
      const data = await apiFetch('/api/inventory');
      updateBalanceUI(data.balance);

      const properties = data.properties || [];
      const items = data.items || [];

      modalBody.replaceChildren();

      // Saldo
      modalBody.appendChild(
        h(
          'div',
          { class: 'inv-balance-card' },
          h(
            'div',
            { class: 'item-meta' },
            h('span', { class: 'badge-label' }, 'Saldo disponível'),
            h('span', { class: 'item-sub' }, `Cidadão: @${data.username}`)
          ),
          h('strong', {}, formatDracma(data.balance))
        )
      );

      // Propriedades
      modalBody.appendChild(h('h3', { class: 'inv-section-title' }, `Propriedades (${properties.length})`));
      if (properties.length === 0) {
        modalBody.appendChild(h('p', { class: 'modal-note' }, 'Você ainda não possui propriedades.'));
      } else {
        const propList = h('div', { class: 'card-list' });
        properties.forEach((prop) => {
          propList.appendChild(
            h(
              'div',
              { class: 'item-card' },
              h(
                'div',
                { class: 'item-meta' },
                h('strong', { class: 'item-title' }, prop.name),
                h('span', { class: 'item-sub' }, `${prop.location} · ${prop.yield_or_detail || prop.category}`)
              ),
              h(
                'div',
                { class: 'item-right' },
                h('span', { class: 'tag tag--alta' }, prop.category.toUpperCase()),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'action-btn action-btn--sm action-btn--ghost',
                    onClick: () => openActionModal('anunciar', { presetType: 'property', presetId: prop.id }),
                  },
                  'Vender'
                )
              )
            )
          );
        });
        modalBody.appendChild(propList);
      }

      // Itens da loja
      modalBody.appendChild(h('h3', { class: 'inv-section-title' }, `Itens Comprados (${items.length})`));
      if (items.length === 0) {
        modalBody.appendChild(h('p', { class: 'modal-note' }, 'Nenhum item no seu inventário ainda. Visite a Loja do Império.'));
      } else {
        const itemList = h('div', { class: 'card-list' });
        items.forEach((it) => {
          const thumb = it.image_url
            ? h('img', { src: it.image_url, alt: it.item_name, class: 'shop-item-thumb', loading: 'lazy' })
            : null;

          itemList.appendChild(
            h(
              'div',
              { class: `item-card${thumb ? ' item-card--with-thumb' : ''}` },
              h(
                'div',
                { class: 'item-card-main' },
                thumb,
                h(
                  'div',
                  { class: 'item-meta' },
                  h('strong', { class: 'item-title' }, `${it.quantity}x ${it.item_name}`),
                  h('span', { class: 'item-sub' }, it.description || it.category)
                )
              ),
              h(
                'div',
                { class: 'item-right' },
                h('span', { class: 'tag tag--estavel' }, it.category),
                (it.category === 'Agrícola' || it.category === 'Minério')
                  ? h(
                      'button',
                      {
                        type: 'button',
                        class: 'action-btn action-btn--sm',
                        onClick: async (ev) => {
                          const qtdStr = prompt(`Quantas unidades de "${it.item_name}" vender ao governo? (Você tem ${it.quantity})`, String(it.quantity));
                          if (!qtdStr) return;
                          const qtd = Math.floor(Number(qtdStr));
                          if (!Number.isInteger(qtd) || qtd <= 0 || qtd > it.quantity) {
                            alert('Quantidade inválida.');
                            return;
                          }
                          const btn = ev.currentTarget;
                          btn.disabled = true;
                          try {
                            const res = await apiFetch('/api/fazenda/vender-governo', {
                              method: 'POST',
                              body: JSON.stringify({ inventoryId: it.id, item_id: it.id, itemId: it.id, quantidade: qtd }),
                            });
                            if (res && typeof res.saldo === 'number') updateBalanceUI(res.saldo);
                            else if (res && typeof res.balance === 'number') updateBalanceUI(res.balance);
                            alert(res.mensagem || `Vendido ${qtd}x ${it.item_name} ao governo!`);
                            openActionModal('inventario');
                          } catch (err) {
                            btn.disabled = false;
                            alert(err.message || 'Erro ao vender ao governo.');
                          }
                        },
                      },
                      'Vender ao Gov.'
                    )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'action-btn action-btn--sm action-btn--ghost',
                    onClick: () => openActionModal('anunciar', { presetType: 'item', presetId: String(it.id) }),
                  },
                  'Vender'
                )
              )
            )
          );
        });
        modalBody.appendChild(itemList);
      }
    } catch (err) {
      if (err.status === 401) return;
      modalBody.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Erro ao carregar inventário.'));
    }
  }

  // ==================== TRANSFERIR ====================

  function renderTransferir() {
    const inputDestino = h('input', { type: 'text', list: 'cidadaos-list', placeholder: 'Ex: Leonidas', required: true });
    const datalist = h('datalist', { id: 'cidadaos-list' }, MOCK_DATA.cidadaos.map((c) => h('option', { value: c })));
    const inputValor = h('input', { type: 'number', min: '0.01', step: 'any', placeholder: '100', required: true });
    const inputNota = h('input', { type: 'text', maxlength: '160', placeholder: 'Ex: Pagamento de suprimentos' });
    const cmdPreview = h('div', { class: 'cmd-preview' }, '.pay @cidadao 0');
    const submitBtn = h('button', { type: 'submit', class: 'action-btn' }, 'Enviar transferência');

    const updatePreview = () => {
      const target = inputDestino.value.trim().replace(/^@/, '') || 'cidadao';
      const val = Number(inputValor.value) || 0;
      cmdPreview.textContent = `.pay @${target} ${val} (${CURRENCY.symbol})`;
    };
    inputDestino.addEventListener('input', updatePreview);
    inputValor.addEventListener('input', updatePreview);

    const form = h(
      'form',
      {
        class: 'modal-form',
        onSubmit: async (event) => {
          event.preventDefault();
          const destinatario = inputDestino.value.trim();
          const valor = Number(inputValor.value);
          if (!destinatario || !Number.isFinite(valor) || valor <= 0) {
            setFeedback('Informe um cidadão válido e um valor maior que zero.', 'error');
            return;
          }
          submitBtn.disabled = true;
          setFeedback('Enviando ordem ao Tesouro...', 'info');
          try {
            const res = await enviarTransacao('transferir', {
              destinatario,
              valor,
              nota: inputNota.value.trim(),
            });
            setFeedback(res.message, res.ok ? 'success' : 'error');
            if (res.ok) {
              form.reset();
              updatePreview();
            }
          } catch {} finally {
            submitBtn.disabled = false;
          }
        },
      },
      h('p', { class: 'modal-note' }, 'Envie dracmas-reais (Dρ) para outro cidadão (equivalente ao comando .pay).'),
      h(
        'div',
        { class: 'form-grid' },
        h('label', { class: 'field' }, h('span', {}, 'Cidadão destinatário'), inputDestino, datalist),
        h('label', { class: 'field' }, h('span', {}, 'Valor (Dρ)'), inputValor)
      ),
      h('label', { class: 'field' }, h('span', {}, 'Motivo (opcional)'), inputNota),
      cmdPreview,
      submitBtn
    );

    modalBody.appendChild(form);
  }

  // ==================== ANUNCIAR / VENDER DO INVENTÁRIO ====================

  async function renderAnunciar(preset = {}) {
    const inputTitulo = h('input', { type: 'text', maxlength: '80', placeholder: 'Ex: Vendo Casa #07 em Termópilas', required: true });
    const selectCat = h(
      'select',
      {},
      h('option', { value: 'Casas (1–39)' }, 'Casas (1–39)'),
      h('option', { value: 'Fazendas (1–9)' }, 'Fazendas (1–9)'),
      h('option', { value: 'Lotes Minerais (1–11)' }, 'Lotes Minerais (1–11)'),
      h('option', { value: 'Itens / Equipamentos' }, 'Itens / Equipamentos'),
      h('option', { value: 'Serviços / Outros' }, 'Serviços / Outros')
    );
    const selectAsset = h('select', {}, h('option', { value: '' }, 'Nenhum (anúncio livre)'));
    const inputQty = h('input', { type: 'number', min: '1', step: '1', value: '1' });
    const qtyField = h('label', { class: 'field', style: 'display:none;' }, h('span', {}, 'Quantidade do item'), inputQty);
    const inputPreco = h('input', { type: 'number', min: '1', step: '1', placeholder: 'Preço em Dρ (ou vazio)' });
    const inputDesc = h('textarea', { maxlength: '260', placeholder: 'Resumo curto exibido no card do Mural.', required: true });
    const inputDetails = h('textarea', { maxlength: '2000', placeholder: 'Detalhes completos (como uma notícia): localização, histórico, vantagens, condições...' });
    const submitBtn = h('button', { type: 'submit', class: 'action-btn' }, 'Publicar anúncio');
    const listWrap = h('div', { class: 'card-list' });

    selectAsset.addEventListener('change', () => {
      qtyField.style.display = selectAsset.value.startsWith('item:') ? 'flex' : 'none';
    });

    const loadInventoryOptions = async () => {
      try {
        const inv = await apiFetch('/api/inventory');
        selectAsset.replaceChildren(h('option', { value: '' }, 'Nenhum (anúncio livre)'));
        (inv.properties || []).forEach((prop) => {
          selectAsset.appendChild(
            h('option', { value: `prop:${prop.id}` }, `Propriedade: ${prop.name} (${prop.location})`)
          );
        });
        (inv.items || []).forEach((it) => {
          selectAsset.appendChild(
            h('option', { value: `item:${it.id}` }, `Item: ${it.item_name} (disp.: ${it.quantity})`)
          );
        });

        if (preset && preset.presetType === 'property' && preset.presetId) {
          selectAsset.value = `prop:${preset.presetId}`;
        } else if (preset && preset.presetType === 'item' && preset.presetId) {
          selectAsset.value = `item:${preset.presetId}`;
          qtyField.style.display = 'flex';
        }
      } catch {}
    };

    const loadAds = async () => {
      listWrap.replaceChildren(h('p', { class: 'modal-note' }, 'Carregando mural...'));
      try {
        const res = await fetch(`${API_URL}/api/mural`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Erro ao carregar anúncios.');

        const ads = data.mural || data.ads || [];
        listWrap.replaceChildren();
        if (ads.length === 0) {
          listWrap.appendChild(h('p', { class: 'modal-note' }, 'Nenhum anúncio publicado ainda.'));
          return;
        }

        ads.forEach((anuncio) => {
          const isLinked = Boolean(anuncio.property_name || anuncio.inventory_item_name);
          listWrap.appendChild(
            h(
              'div',
              { class: 'item-card item-card--stack' },
              h(
                'div',
                { style: 'display:flex; justify-content:space-between; gap:0.6rem; align-items:center;' },
                h('strong', { class: 'item-title' }, anuncio.title),
                h('span', { class: 'item-price' }, formatAdPrice(anuncio.price))
              ),
              h('span', { class: 'item-sub' }, anuncio.description),
              h(
                'div',
                { style: 'display:flex; justify-content:space-between; gap:0.6rem; align-items:center; flex-wrap:wrap;' },
                h(
                  'span',
                  { class: 'item-sub' },
                  `${anuncio.category} · por @${anuncio.author}${isLinked ? ' · Transferência automática' : ''}`
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'action-btn action-btn--sm action-btn--ghost',
                    onClick: () => openAdDetail(anuncio, () => openActionModal('anunciar')),
                  },
                  'Ver detalhes'
                )
              )
            )
          );
        });
      } catch (err) {
        listWrap.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Não foi possível carregar o mural.'));
      }
    };

    const form = h(
      'form',
      {
        class: 'modal-form',
        onSubmit: async (event) => {
          event.preventDefault();
          const title = inputTitulo.value.trim();
          const description = inputDesc.value.trim();
          if (!title || !description) {
            setFeedback('Preencha título e resumo do anúncio.', 'error');
            return;
          }

          const selected = selectAsset.value;
          const payload = {
            title,
            category: selectCat.value,
            price: inputPreco.value === '' ? null : Number(inputPreco.value),
            description,
            details: inputDetails.value.trim(),
          };

          if (selected.startsWith('prop:')) {
            payload.property_id = selected.slice(5);
          } else if (selected.startsWith('item:')) {
            payload.inventory_id = Number(selected.slice(5));
            payload.item_quantity = Math.max(1, Math.floor(Number(inputQty.value) || 1));
          }

          submitBtn.disabled = true;
          setFeedback('Publicando anúncio no mural...', 'info');
          try {
            await apiFetch('/api/mural', {
              method: 'POST',
              body: JSON.stringify(payload),
            });
            setFeedback('Anúncio publicado com sucesso!', 'success');
            form.reset();
            qtyField.style.display = 'none';
            await Promise.all([loadInventoryOptions(), loadAds()]);
          } catch (err) {
            if (err.status !== 401) setFeedback(err.message || 'Erro ao publicar anúncio.', 'error');
          } finally {
            submitBtn.disabled = false;
          }
        },
      },
      h('label', { class: 'field' }, h('span', {}, 'Título'), inputTitulo),
      h(
        'div',
        { class: 'form-grid' },
        h('label', { class: 'field' }, h('span', {}, 'Categoria'), selectCat),
        h('label', { class: 'field' }, h('span', {}, 'Valor (Dρ)'), inputPreco)
      ),
      h('label', { class: 'field' }, h('span', {}, 'Item ou propriedade do seu inventário (transferência automática)'), selectAsset),
      qtyField,
      h('label', { class: 'field' }, h('span', {}, 'Resumo curto'), inputDesc),
      h('label', { class: 'field' }, h('span', {}, 'Detalhes completos (estilo notícia, opcional)'), inputDetails),
      submitBtn
    );

    modalBody.append(form, h('hr', { class: 'section-divider' }), h('span', { class: 'badge-label' }, 'Mural recente'), listWrap);
    await Promise.all([loadInventoryOptions(), loadAds()]);
  }

  // ==================== REGISTRO ====================

  function renderRegistro() {
    let scope = 'me';
    const listWrap = h('div', {});
    const tabsWrap = h('div', { class: 'tab-row' });

    const scopes = [
      { key: 'me', label: 'Minhas transações' },
      { key: 'all', label: 'Registro geral' },
    ];

    const loadTransactions = async () => {
      listWrap.replaceChildren(h('p', { class: 'modal-note' }, 'Consultando archeía-synallagón...'));
      try {
        const data = await apiFetch(`/api/transactions?scope=${scope}`);
        const rows = data.transactions || [];
        listWrap.replaceChildren();
        if (rows.length === 0) {
          listWrap.appendChild(h('p', { class: 'modal-note' }, 'Nenhuma transação registrada ainda.'));
          return;
        }

        rows.forEach((entry) => {
          const isIncoming = entry.receiver.toLowerCase() === currentUsername.toLowerCase();
          const sinal = isIncoming ? '+' : '−';
          const priceClass = isIncoming ? 'item-price item-price--in' : 'item-price item-price--out';
          const titulo = `${entry.sender} → ${entry.receiver}`;
          const detalhe = [entry.description || entry.type, formatDateBR(entry.created_at)].filter(Boolean).join(' · ');

          listWrap.appendChild(
            h(
              'div',
              { class: 'ledger-row' },
              h('strong', { class: 'item-title' }, titulo),
              h('span', { class: priceClass }, `${sinal} ${formatDracma(entry.amount)}`),
              h('span', { class: 'item-sub' }, detalhe),
              h('span', { class: 'ledger-id' }, `#${entry.protocolo || `AS-${entry.id}`}`)
            )
          );
        });
      } catch (err) {
        if (err.status === 401) return;
        listWrap.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Erro ao carregar histórico.'));
        setFeedback('Não foi possível consultar o histórico na API.', 'error');
      }
    };

    scopes.forEach((s) => {
      const tab = h(
        'button',
        {
          type: 'button',
          class: `tab-btn${s.key === scope ? ' is-active' : ''}`,
          onClick: () => {
            scope = s.key;
            tabsWrap.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('is-active'));
            tab.classList.add('is-active');
            loadTransactions();
          },
        },
        s.label
      );
      tabsWrap.appendChild(tab);
    });

    modalBody.append(
      h('div', { class: 'ledger-head' }, h('span', {}, 'archeía-synallagón · ἀρχεῖα συναλλαγῶν'), h('span', {}, 'Livro Razão')),
      tabsWrap,
      listWrap
    );
    loadTransactions();
  }

  // ==================== NOTÍCIAS ====================

  async function renderNoticias() {
    const listWrap = h('div', { class: 'card-list' }, h('p', { class: 'modal-note' }, 'Carregando manchetes do Império Espartano...'));
    modalBody.append(h('p', { class: 'modal-note' }, 'Boletins oficiais do Tesouro Monetário Espartano.'), listWrap);

    try {
      const res = await fetch(`${API_URL}/api/news`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Erro ao carregar notícias.');
      const items = data.news || [];
      listWrap.replaceChildren();
      if (items.length === 0) {
        listWrap.appendChild(h('p', { class: 'modal-note' }, 'Nenhuma manchete publicada ainda.'));
        return;
      }
      items.forEach((news) => {
        const hasImg = Boolean(news.image_url);
        listWrap.appendChild(
          h(
            'a',
            { href: `./noticia.html?id=${encodeURIComponent(news.id)}`, class: hasImg ? 'news-card' : 'news-card news-card--no-img' },
            hasImg ? h('img', { src: news.image_url, alt: news.title, class: 'news-thumb', loading: 'lazy' }) : null,
            h(
              'div',
              { class: 'news-copy' },
              h('strong', { class: 'item-title' }, news.title),
              h('span', { class: 'item-sub' }, news.summary),
              h('span', { class: 'news-read' }, 'Ler notícia completa →')
            )
          )
        );
      });
    } catch (err) {
      listWrap.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Erro ao consultar notícias da API.'));
    }
  }

  // ==================== LEADERBOARD ====================

  async function renderLeaderboard() {
    const listWrap = h('div', { class: 'card-list' }, h('p', { class: 'modal-note' }, 'Consultando o tesouro imperial...'));
    modalBody.append(h('p', { class: 'modal-note' }, 'Ranking oficial dos cidadãos por saldo em dracmas-reais (Dρ).'), listWrap);

    try {
      const res = await fetch(`${API_URL}/api/leaderboard`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Erro ao carregar ranking.');
      const rows = data.leaderboard || [];
      listWrap.replaceChildren();
      rows.forEach((entry) => {
        const isMe = entry.username.toLowerCase() === currentUsername.toLowerCase();
        listWrap.appendChild(
          h(
            'div',
            { class: 'item-card', style: isMe ? 'border-color: var(--gold-bright); background: rgba(214, 162, 76, 0.12);' : '' },
            h(
              'div',
              { class: 'item-meta' },
              h('strong', { class: 'item-title' }, `#${entry.rank} — ${entry.username}${isMe ? ' (você)' : ''}`),
              h('span', { class: 'item-sub' }, entry.role === 'admin' ? 'Administrador' : 'Cidadão')
            ),
            h('div', { class: 'item-right' }, h('span', { class: 'item-price' }, formatDracma(entry.balance)))
          )
        );
      });
    } catch (err) {
      listWrap.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Erro ao consultar o ranking.'));
    }
  }

  // ==================== LOJA & MERCADO ====================

  const BASE_MONEY_SUPPLY = 100001;
  let currentInflation = { factor: 1.0, totalSupply: BASE_MONEY_SUPPLY, source: 'estimado' };

  const GOVERNMENT_BUYBACK = [
    { id: 'minerio-ferro', nome: 'Minério de Ferro', basePrice: 30, detalhe: 'Recompra direta pelo Tesouro Nacional.' },
    { id: 'terra-rara', nome: 'Terras Raras', basePrice: 120, detalhe: 'Minério estratégico dos Lotes 1–11.' },
    { id: 'saca-trigo', nome: 'Saca de Trigo', basePrice: 22, detalhe: 'Colheita das Fazendas 1–9.' },
  ];

  function applyInflation(basePrice) {
    return Math.max(1, Math.round((Number(basePrice) || 0) * currentInflation.factor));
  }

  async function fetchInflation() {
    let totalCirculante = 0;
    try {
      const lbRes = await fetch(`${API_URL}/api/leaderboard`);
      if (lbRes.ok) {
        const lbData = await lbRes.json();
        totalCirculante = (lbData.leaderboard || []).reduce((acc, r) => acc + (Number(r.balance) || 0), 0);
      }
    } catch {}

    currentInflation = {
      factor: Math.max(1.0, totalCirculante / BASE_MONEY_SUPPLY),
      totalSupply: totalCirculante,
      source: 'circulação',
    };
    return currentInflation;
  }

  async function renderLoja() {
    let section = 'tesouro';
    let sub = 'propriedades';

    const inflationEl = h('div', { class: 'inflation-banner' }, h('span', {}, 'Calculando índice de inflação imperial...'));
    const sectionsWrap = h('div', { class: 'shop-sections' });
    const subtabsWrap = h('div', { class: 'shop-subtabs' });
    const contentWrap = h('div', { class: 'card-list' });

    const getSubOptions = () => (section === 'tesouro'
      ? [
          { key: 'propriedades', label: 'Propriedades' },
          { key: 'itens', label: 'Itens da Loja' },
        ]
      : [
          { key: 'venda', label: 'À Venda (Players)' },
        ]);

    const renderInflationBanner = () => {
      const pct = ((currentInflation.factor - 1) * 100).toFixed(1);
      const sinal = Number(pct) >= 0 ? `+${pct}%` : `${pct}%`;
      inflationEl.replaceChildren(
        h('span', {}, 'Inflação automática ', h('strong', {}, `${currentInflation.factor.toFixed(2)}x (${sinal})`)),
        h('span', { class: 'item-sub' }, `Base: ${formatDracma(currentInflation.totalSupply)}`)
      );
    };

    const renderSectionButtons = () => {
      sectionsWrap.replaceChildren();
      [
        { key: 'tesouro', label: 'Tesouro (Governo)' },
        { key: 'mercado', label: 'Mercado (Players)' },
      ].forEach((s) => {
        sectionsWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              class: `shop-section-btn${section === s.key ? ' is-active' : ''}`,
              onClick: () => {
                section = s.key;
                sub = getSubOptions()[0].key;
                renderSectionButtons();
                renderSubtabs();
                renderContent();
              },
            },
            s.label
          )
        );
      });
    };

    const renderSubtabs = () => {
      subtabsWrap.replaceChildren();
      getSubOptions().forEach((st) => {
        subtabsWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              class: `tab-btn${sub === st.key ? ' is-active' : ''}`,
              onClick: () => {
                sub = st.key;
                renderSubtabs();
                renderContent();
              },
            },
            st.label
          )
        );
      });
    };

    const renderContent = async () => {
      contentWrap.replaceChildren();

      if (section === 'tesouro' && sub === 'propriedades') {
        contentWrap.appendChild(h('p', { class: 'modal-note' }, 'Carregando propriedades do Tesouro...'));
        try {
          const data = await apiFetch('/api/properties');
          const properties = data.properties || [];
          contentWrap.replaceChildren();
          properties.forEach((item) => {
            const disponivel = AVAILABLE_OWNERS.has(item.owner);
            const precoFinal = applyInflation(item.price_or_rent);
            const btn = h(
              'button',
              {
                type: 'button',
                class: 'action-btn action-btn--sm',
                disabled: !disponivel,
                onClick: async () => {
                  btn.disabled = true;
                  setFeedback('Enviando ordem de compra...', 'info');
                  try {
                    const res = await enviarTransacao('comprar', { propertyId: item.id });
                    setFeedback(res.message, res.ok ? 'success' : 'error');
                    if (res.ok) {
                      item.owner = currentUsername || 'Você';
                      renderContent();
                    } else {
                      btn.disabled = false;
                    }
                  } catch {}
                },
              },
              disponivel ? 'Comprar' : 'Indisponível'
            );

            contentWrap.appendChild(
              h(
                'div',
                { class: 'item-card' },
                h(
                  'div',
                  { class: 'item-meta' },
                  h('strong', { class: 'item-title' }, item.name),
                  h('span', { class: 'item-sub' }, `${item.location} · ${item.yield_or_detail || ''}`),
                  h('span', { class: 'item-sub' }, `Proprietário: ${item.owner}`)
                ),
                h('div', { class: 'item-right' }, h('span', { class: 'item-price' }, formatDracma(precoFinal)), btn)
              )
            );
          });
        } catch (err) {
          if (err.status === 401) return;
          contentWrap.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Erro ao carregar propriedades.'));
        }
        return;
      }

      if (section === 'tesouro' && sub === 'itens') {
        contentWrap.appendChild(h('p', { class: 'modal-note' }, 'Carregando itens da Loja Imperial...'));
        try {
          const data = await fetch(`${API_URL}/api/shop`).then((r) => r.json());
          const items = data.items || [];
          contentWrap.replaceChildren();
          if (items.length === 0) {
            contentWrap.appendChild(h('p', { class: 'modal-note' }, 'Nenhum item disponível no momento.'));
            return;
          }
          items.forEach((item) => {
            const outOfStock = Number(item.stock) <= 0;
            const btn = h(
              'button',
              {
                type: 'button',
                class: 'action-btn action-btn--sm',
                disabled: outOfStock,
                onClick: async () => {
                  btn.disabled = true;
                  setFeedback(`Comprando ${item.name}...`, 'info');
                  try {
                    const res = await apiFetch(`/api/shop/${item.id}/buy`, {
                      method: 'POST',
                      body: JSON.stringify({ quantity: 1 }),
                    });
                    updateBalanceUI(res.balance);
                    setFeedback(`${item.name} adicionado ao seu Inventário! Saldo: ${formatDracma(res.balance)}.`, 'success');
                    renderContent();
                  } catch (err) {
                    if (err.status !== 401) {
                      setFeedback(err.message || 'Erro ao comprar item.', 'error');
                      btn.disabled = false;
                    }
                  }
                },
              },
              outOfStock ? 'Esgotado' : 'Comprar'
            );

            const thumb = item.image_url
              ? h('img', { src: item.image_url, alt: item.name, class: 'shop-item-thumb', loading: 'lazy' })
              : null;

            contentWrap.appendChild(
              h(
                'div',
                { class: `item-card${thumb ? ' item-card--with-thumb' : ''}` },
                h(
                  'div',
                  { class: 'item-card-main' },
                  thumb,
                  h(
                    'div',
                    { class: 'item-meta' },
                    h('strong', { class: 'item-title' }, item.name),
                    h('span', { class: 'item-sub' }, item.description || item.category),
                    h('span', { class: 'item-sub' }, `${item.category} · Estoque: ${item.stock}`)
                  )
                ),
                h('div', { class: 'item-right' }, h('span', { class: 'item-price' }, formatDracma(item.adjusted_price)), btn)
              )
            );
          });
        } catch (err) {
          contentWrap.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Erro ao carregar itens.'));
        }
        return;
      }

      if (section === 'mercado' && sub === 'venda') {
        contentWrap.appendChild(h('p', { class: 'modal-note' }, 'Carregando anúncios dos players...'));
        try {
          const data = await apiFetch('/api/mural');
          const anuncios = data.mural || data.ads || [];
          contentWrap.replaceChildren();

          if (anuncios.length === 0) {
            contentWrap.appendChild(h('p', { class: 'modal-note' }, 'Nenhum anúncio no Mural da Ágora.'));
            return;
          }

          anuncios.forEach((anuncio) => {
            const isOwner = String(anuncio.author || '').toLowerCase() === String(currentUsername || '').toLowerCase();
            const canDelete = isOwner || currentRole === 'admin';
            const canBuy = !isOwner && anuncio.price !== null && Number(anuncio.price) > 0;
            const linkedBadge = anuncio.property_name
              ? ` · [${anuncio.property_name}]`
              : anuncio.inventory_item_name
              ? ` · [${anuncio.item_quantity || 1}x ${anuncio.inventory_item_name}]`
              : '';

            const actions = [
              h(
                'button',
                {
                  type: 'button',
                  class: 'action-btn action-btn--sm action-btn--ghost',
                  onClick: () => openAdDetail(anuncio, () => openActionModal('loja')),
                },
                'Ver detalhes'
              ),
            ];

            if (canBuy) {
              const buyBtn = h(
                'button',
                {
                  type: 'button',
                  class: 'action-btn action-btn--sm',
                  onClick: async () => {
                    buyBtn.disabled = true;
                    setFeedback('Liquidando compra e transferência...', 'info');
                    try {
                      const res = await apiFetch(`/api/mural/${anuncio.id}/buy`, { method: 'POST' });
                      updateBalanceUI(res.balance);
                      const extra = res.transfer_note ? ` (${res.transfer_note})` : '';
                      setFeedback(`Anúncio "${anuncio.title}" comprado${extra}! Saldo: ${formatDracma(res.balance)}.`, 'success');
                      renderContent();
                    } catch (err) {
                      if (err.status !== 401) {
                        setFeedback(err.message || 'Erro ao comprar anúncio.', 'error');
                        buyBtn.disabled = false;
                      }
                    }
                  },
                },
                'Comprar'
              );
              actions.push(buyBtn);
            }

            if (canDelete) {
              const deleteBtn = h(
                'button',
                {
                  type: 'button',
                  class: 'action-btn action-btn--sm action-btn--ghost',
                  onClick: async () => {
                    if (!window.confirm(`Apagar o anúncio "${anuncio.title}"?`)) return;
                    deleteBtn.disabled = true;
                    setFeedback('Apagando anúncio...', 'info');
                    try {
                      await apiFetch(`/api/mural/${anuncio.id}`, { method: 'DELETE' });
                      setFeedback('Anúncio removido do Mural.', 'success');
                      renderContent();
                    } catch (err) {
                      if (err.status !== 401) {
                        setFeedback(err.message || 'Erro ao apagar anúncio.', 'error');
                        deleteBtn.disabled = false;
                      }
                    }
                  },
                },
                'Apagar'
              );
              actions.push(deleteBtn);
            }

            contentWrap.appendChild(
              h(
                'div',
                { class: 'item-card item-card--stack' },
                h(
                  'div',
                  { style: 'display:flex; justify-content:space-between; gap:0.6rem; align-items:center;' },
                  h('strong', { class: 'item-title' }, anuncio.title),
                  h('span', { class: 'item-price' }, formatAdPrice(anuncio.price))
                ),
                h('span', { class: 'item-sub' }, anuncio.description || ''),
                h(
                  'div',
                  { style: 'display:flex; justify-content:space-between; gap:0.6rem; align-items:center; flex-wrap:wrap;' },
                  h('span', { class: 'item-sub' }, `${anuncio.category || 'Geral'} · por @${anuncio.author || 'player'}${linkedBadge}`),
                  h('div', { style: 'display:flex; gap:0.4rem; flex-wrap:wrap;' }, ...actions)
                )
              )
            );
          });
        } catch (err) {
          if (err.status === 401) return;
          contentWrap.replaceChildren(h('p', { class: 'modal-note' }, err.message || 'Erro ao carregar anúncios.'));
        }
        return;
      }

      if (section === 'mercado' && sub === 'vender') {
        contentWrap.appendChild(h('p', { class: 'modal-note' }, 'Recompra direta pelo Tesouro (ajustada pela inflação):'));
        GOVERNMENT_BUYBACK.forEach((item) => {
          const precoPago = applyInflation(item.basePrice);
          const btn = h(
            'button',
            {
              type: 'button',
              class: 'action-btn action-btn--sm',
              onClick: async () => {
                btn.disabled = true;
                setFeedback(`Vendendo ${item.nome} ao Tesouro...`, 'info');
                try {
                  const res = await apiFetch('/api/treasury/buyback', {
                    method: 'POST',
                    body: JSON.stringify({ itemId: item.id, quantity: 1 }),
                  });
                  updateBalanceUI(res.balance);
                  setFeedback(`Venda concluída: +${formatDracma(res.total_price)}. Saldo: ${formatDracma(res.balance)}.`, 'success');
                } catch (err) {
                  if (err.status !== 401) setFeedback(err.message || 'Erro na recompra.', 'error');
                } finally {
                  btn.disabled = false;
                }
              },
            },
            'Vender'
          );

          contentWrap.appendChild(
            h(
              'div',
              { class: 'item-card' },
              h(
                'div',
                { class: 'item-meta' },
                h('strong', { class: 'item-title' }, item.nome),
                h('span', { class: 'item-sub' }, item.detalhe)
              ),
              h('div', { class: 'item-right' }, h('span', { class: 'item-price item-price--in' }, formatDracma(precoPago)), btn)
            )
          );
        });
      }
    };

    modalBody.append(inflationEl, sectionsWrap, subtabsWrap, contentWrap);
    await fetchInflation();
    renderInflationBanner();
    renderSectionButtons();
    renderSubtabs();
    renderContent();
  }

  const ACTIONS = {
    inventario: { kicker: 'Bens do Cidadão', title: 'Meu Inventário', render: renderInventario },
    transferir: { kicker: 'Remessa Oficial · .pay', title: 'Transferir', render: renderTransferir },
    anunciar: { kicker: 'Mural da Ágora', title: 'Anunciar / Vender', render: renderAnunciar },
    registro: { kicker: 'archeía-synallagón', title: 'Registro de transações', render: renderRegistro },
    noticias: { kicker: 'Portal do Império Espartano', title: 'Notícias econômicas', render: renderNoticias },
    leaderboard: { kicker: 'Glória de Esparta', title: 'Ranking de Cidadãos', render: renderLeaderboard },
    loja: { kicker: 'Comércio & Inflação Automática', title: 'Loja do Império', render: renderLoja },
  };

  function openActionModal(actionKey, payload) {
    const config = ACTIONS[actionKey];
    if (!config) return;
    currentModalAction = actionKey;
    modalKicker.textContent = config.kicker;
    modalTitle.textContent = config.title;
    modalBody.replaceChildren();
    clearFeedback();
    config.render(payload);
    modalBackdrop.classList.add('is-open');
    modalBackdrop.setAttribute('aria-hidden', 'false');
    if (modalClose) modalClose.focus();
  }

  function closeModal() {
    if (!modalBackdrop.classList.contains('is-open')) return;
    if (document.activeElement && modalBackdrop.contains(document.activeElement)) document.activeElement.blur();
    modalBackdrop.classList.remove('is-open');
    modalBackdrop.setAttribute('aria-hidden', 'true');
    currentModalAction = null;
    clearFeedback();
  }

  function navigateWithFade(url) {
    document.body.classList.add('is-exiting');
    window.setTimeout(() => {
      window.location.href = url;
    }, 460);
  }

  actionButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      if (modalBackdrop.classList.contains('is-open') && currentModalAction === action) {
        closeModal();
        return;
      }
      openActionModal(action);
    });
  });

  if (modalClose) modalClose.addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', (e) => { if (e.target === modalBackdrop) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalBackdrop.classList.contains('is-open')) closeModal();
  });

  if (btnMap) {
    btnMap.addEventListener('click', (e) => {
      e.preventDefault();
      navigateWithFade('./mapa.html');
    });
  }

  if (btnLogout) {
    btnLogout.addEventListener('click', () => {
      localStorage.removeItem(STORAGE_KEYS.session);
      localStorage.removeItem(STORAGE_KEYS.token);
      localStorage.removeItem(STORAGE_KEYS.username);
      navigateWithFade('./index.html');
    });
  }

  async function loadHomeNews() {
    const wrap = document.getElementById('home-news-list');
    if (!wrap) return;
    try {
      const res = await fetch(`${API_URL}/api/news`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Erro ao carregar notícias.');
      const items = (data.news || []).slice(0, 3);
      wrap.replaceChildren();
      if (items.length === 0) {
        wrap.appendChild(h('p', { class: 'modal-note' }, 'Nenhuma manchete publicada ainda.'));
        return;
      }
      items.forEach((news) => {
        const hasImg = Boolean(news.image_url);
        wrap.appendChild(
          h(
            'a',
            { href: `./noticia.html?id=${encodeURIComponent(news.id)}`, class: hasImg ? 'news-card' : 'news-card news-card--no-img' },
            hasImg ? h('img', { src: news.image_url, alt: news.title, class: 'news-thumb', loading: 'lazy' }) : null,
            h(
              'div',
              { class: 'news-copy' },
              h('strong', { class: 'item-title' }, news.title),
              h('span', { class: 'item-sub' }, news.summary),
              h('span', { class: 'news-read' }, 'Ler notícia completa →')
            )
          )
        );
      });
    } catch {
      wrap.replaceChildren(h('p', { class: 'modal-note' }, 'Não foi possível carregar as notícias agora.'));
    }
  }

  async function init() {
    if (!getToken()) {
      clearSessionAndRedirect();
      return;
    }

    currentUsername = getUsuarioLogado();
    updateUserUI(currentUsername || '...');
    loadHomeNews();

    try {
      const info = await getSaldo();
      updateBalanceUI(info.saldo);
    } catch (err) {
      if (err.status === 401) return;
      if (balanceEl) balanceEl.textContent = `Saldo: ${CURRENCY.symbol} erro ao carregar`;
    }
  }

  init();
})();