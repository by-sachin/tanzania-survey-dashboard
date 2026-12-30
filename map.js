'use strict';

/**
 * GisMap — Professional Leaflet-based interactive GIS map module
 * with basemap switching (OpenStreetMap, Satellite+Labels),
 * live coordinate readout, measurement mini-maps, status-coded borehole pins,
 * table<->map synchronization, and graceful offline SVG fallback.
 */
window.GisMap = (() => {
  const TZ_CENTER = [-6.369, 34.8888];
  const TZ_ZOOM = 6;
  const MIN_MARKER_ZOOM = 0;
  const instances = new Map();

  const BASEMAPS = {
    street: {
      label: 'OpenStreetMap',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      options: {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
        maxZoom: 19,
      },
    },
    satellite: {
      label: 'Satellite',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      labelsUrl: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      options: {
        attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
        maxZoom: 19,
      },
    },
  };

  const BOUNDARY_CONFIG = {
    adm1: {
      url: './data/boundaries/adm1.geojson?v=codab-20261218',
      pane: 'boundaryAdm1Pane',
      color: '#16a34a',
      casingColor: '#14532d',
      weight: 2.4,
      casingWeight: 4.0,
      opacity: 0.95,
      minLabelZoom: 5,
      labelClass: 'gis-lbl-adm1',
      defaultOn: true,
    },
    adm2: {
      url: './data/boundaries/adm2.geojson?v=codab-20261218',
      pane: 'boundaryAdm2Pane',
      color: '#2563eb',
      weight: 1.5,
      opacity: 0.88,
      minLabelZoom: 7,
      labelClass: 'gis-lbl-adm2',
      defaultOn: true,
    },
    adm3: {
      url: './data/boundaries/adm3.geojson?v=codab-20261218',
      pane: 'boundaryAdm3Pane',
      color: '#1e293b',
      satColor: '#e2e8f0',
      weight: 0.85,
      opacity: 0.68,
      minLabelZoom: 10,
      labelClass: 'gis-lbl-adm3',
      defaultOn: false,
      viewportLabels: true,
    },
  };

  const boundaryCache = new Map();

  function statusColor(status) {
    if (status === 'Active') return '#10b981';
    if (status === 'Needs Repair') return '#f59e0b';
    return '#ef4444';
  }

  function statusBadgeClass(status) {
    if (status === 'Active') return 'pill-success';
    if (status === 'Needs Repair') return 'pill-warning';
    return 'pill-danger';
  }

  function esc(str) {
    return window.Charts?.escapeHtml ? window.Charts.escapeHtml(str) : String(str ?? '');
  }

  function hasLeaflet() {
    return typeof window.L !== 'undefined' && typeof window.L.map === 'function';
  }

  function makeBasemapGroup(key) {
    const def = BASEMAPS[key] || BASEMAPS.street;
    const baseTile = L.tileLayer(def.url, { ...def.options, pane: 'tilePane' });
    const layers = [baseTile];
    if (def.labelsUrl) {
      layers.push(
        L.tileLayer(def.labelsUrl, {
          maxZoom: def.options.maxZoom,
          opacity: 0.9,
          pane: 'overlayPane',
        })
      );
    }
    const group = L.layerGroup(layers);
    group._baseTile = baseTile;
    return group;
  }

  function isValidGeoPoint(latRaw, lonRaw) {
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
    if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) return false;
    return true;
  }

  function surveyTypeColor(surveyType) {
    const t = String(surveyType || '').toUpperCase();
    if (t === 'BASELINE') return '#facc15';
    if (t === 'REHAB') return '#22c55e';
    if (t === 'RECCE') return '#ef4444';
    return null;
  }

  function surveyTypeSize(surveyType, selected = false) {
    const t = String(surveyType || '').toUpperCase();
    // Concentric sizing so overlapping Recce/Baseline/Rehab points at the same GPS all remain visible.
    if (t === 'REHAB') return selected ? 32 : 26;
    if (t === 'BASELINE') return selected ? 26 : 20;
    if (t === 'RECCE') return selected ? 20 : 14;
    return selected ? 22 : 15;
  }

  function surveyTypeZOffset(surveyType, selected = false) {
    if (selected) return 500;
    const t = String(surveyType || '').toUpperCase();
    if (t === 'RECCE') return 300;
    if (t === 'BASELINE') return 200;
    if (t === 'REHAB') return 100;
    return 0;
  }

  function createBoreholeIcon(status, selected = false, surveyType = '') {
    const t = String(surveyType || '').toUpperCase();
    const color = surveyTypeColor(t) || statusColor(status);
    const borderCol = t === 'BASELINE' ? '#a16207' : '#ffffff';
    const size = surveyTypeSize(t, selected);
    const ring = selected ? `<span class="gis-marker-pulse" style="border-color:${color};"></span>` : '';
    return L.divIcon({
      className: 'gis-marker-wrap',
      html: `${ring}<span class="gis-marker-dot${selected ? ' is-selected' : ''}" style="width:${size}px;height:${size}px;background:${color};border:1.5px solid ${borderCol};box-shadow:0 0 0 1px rgba(15,23,42,0.35),0 2px 6px rgba(0,0,0,0.38);"></span>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -(size / 2 + 4)],
    });
  }

  function createSurveyPinIcon(surveyType) {
    const t = String(surveyType || '').toUpperCase();
    const color = surveyTypeColor(t) || '#ef4444';
    const borderCol = t === 'BASELINE' ? '#a16207' : '#ffffff';
    const size = surveyTypeSize(t, false);
    return L.divIcon({
      className: 'gis-marker-wrap',
      html: `<span class="gis-survey-pin" style="width:${size}px;height:${size}px;background:${color};border:1.5px solid ${borderCol};box-shadow:0 0 0 1px rgba(15,23,42,0.3),0 2px 5px rgba(0,0,0,0.35);"></span>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -(size / 2 + 2)],
    });
  }

  function driveImageUrls(rawUrl) {
    const clean = String(rawUrl || '').trim();
    if (!clean) return null;
    let m = clean.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/)
      || clean.match(/[?&]id=([a-zA-Z0-9_-]{10,})/)
      || clean.match(/\/d\/([a-zA-Z0-9_-]{10,})(?:[=/]|$)/);
    if (m) {
      const id = m[1];
      return {
        openUrl: clean,
        primary: `https://drive.google.com/thumbnail?id=${id}&sz=w800`,
        fb1: `https://lh3.googleusercontent.com/d/${id}=w800`,
        fb2: `https://drive.google.com/uc?export=view&id=${id}`,
      };
    }
    return { openUrl: clean, primary: clean, fb1: '', fb2: '' };
  }

  function buildPopupPhotoHtml(photoList, alt) {
    const list = Array.isArray(photoList) ? photoList.filter((p) => p && p.url) : [];
    if (!list.length) return '';
    const u = driveImageUrls(list[0].url);
    if (!u) return '';
    const extra = list.length > 1 ? `<span class="gis-popup-photo-count">+${list.length - 1}</span>` : '';
    return `
      <a class="gis-popup-photo-wrap" href="${esc(u.openUrl)}" target="_blank" rel="noopener" title="Open full photo">
        <img
          class="gis-popup-photo"
          src="${esc(u.primary)}"
          alt="${esc(alt || 'Borehole photo')}"
          data-fb1="${esc(u.fb1)}"
          data-fb2="${esc(u.fb2)}"
          referrerpolicy="no-referrer"
          loading="lazy"
        />
        ${extra}
      </a>`;
  }

  function buildBoreholePopupHtml(b, photos) {
    const lat = Number(b.latitude).toFixed(5);
    const lon = Number(b.longitude).toFixed(5);
    const coords = `${lat}, ${lon}`;
    const photoHtml = buildPopupPhotoHtml(photos || b.photos || [], b.boreholeId);
    return `
      <div class="gis-popup">
        <div class="gis-popup-head">
          <div>
            <div class="gis-popup-id">${esc(b.boreholeId)}</div>
            <div class="gis-popup-name">${esc(b.name)}</div>
          </div>
          <span class="pill ${statusBadgeClass(b.status)}">${esc(b.status)}</span>
        </div>
        ${photoHtml}
        <div class="gis-popup-grid">
          <div class="gis-popup-kv"><span>Region</span><strong>${esc(b.province || '—')}</strong></div>
          <div class="gis-popup-kv"><span>District</span><strong>${esc(b.district || '—')}</strong></div>
          <div class="gis-popup-kv" style="grid-column:1 / -1;"><span>Council</span><strong>${esc(b.municipality || '—')}</strong></div>
        </div>
        <div class="gis-popup-foot">
          <code class="gis-popup-coords">${coords}</code>
          <button type="button" class="gis-copy-btn" data-copy-coords="${coords}">Copy</button>
        </div>
      </div>`;
  }

  function buildSurveyPopupHtml(s) {
    const lat = Number(s.latitude).toFixed(5);
    const lon = Number(s.longitude).toFixed(5);
    const sType = String(s.surveyType || 'RECCE').toUpperCase();
    const pillCls = sType === 'BASELINE' ? 'pill-baseline' : sType === 'REHAB' ? 'pill-rehab' : 'pill-info';
    const photoHtml = buildPopupPhotoHtml(s.photos || [], s.boreholeId || s.surveyId);
    return `
      <div class="gis-popup">
        <div class="gis-popup-head">
          <div>
            <div class="gis-popup-id">${esc(s.surveyId)}</div>
            <div class="gis-popup-name">${esc(s.boreholeId || '')} ${s.boreholeName ? '· ' + esc(s.boreholeName) : ''}</div>
          </div>
          <span class="pill ${pillCls}">${esc(sType)}</span>
        </div>
        ${photoHtml}
        <div class="gis-popup-grid">
          <div class="gis-popup-kv"><span>Surveyor</span><strong>${esc(s.surveyorName || '—')}</strong></div>
          <div class="gis-popup-kv"><span>Accuracy</span><strong>±${Number(s.gpsAccuracy || 0).toFixed(1)} m</strong></div>
          <div class="gis-popup-kv"><span>BH Offset</span><strong>${Number(s.distanceMeters || 0).toFixed(1)} m</strong></div>
          <div class="gis-popup-kv"><span>Submitted</span><strong>${esc((s.submittedAt || '').slice(0, 10))}</strong></div>
        </div>
        <div class="gis-popup-foot">
          <code class="gis-popup-coords">${lat}, ${lon}</code>
          <button type="button" class="gis-copy-btn" data-copy-coords="${lat}, ${lon}">Copy</button>
        </div>
      </div>`;
  }

  function bindCopyHandlers(container) {
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy-coords]');
      if (!btn) return;
      const val = btn.getAttribute('data-copy-coords');
      if (!val) return;
      navigator.clipboard?.writeText(val).then(() => {
        const orig = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = orig; }, 1200);
      }).catch(() => {});
    });
    container.addEventListener('error', (e) => {
      const img = e.target;
      if (!img || img.tagName !== 'IMG' || !img.classList?.contains('gis-popup-photo')) return;
      const step = Number(img.dataset.fbStep || '0');
      if (step === 0 && img.dataset.fb1) {
        img.dataset.fbStep = '1';
        img.src = img.dataset.fb1;
      } else if (step <= 1 && img.dataset.fb2) {
        img.dataset.fbStep = '2';
        img.src = img.dataset.fb2;
      } else {
        img.closest('.gis-popup-photo-wrap')?.remove();
      }
    }, true);
  }

  function fetchBoundaryGeoJson(tier) {
    const cfg = BOUNDARY_CONFIG[tier];
    if (!cfg) return Promise.reject(new Error(`Unknown boundary tier: ${tier}`));
    const cached = boundaryCache.get(tier);
    if (cached?.data) return Promise.resolve(cached.data);
    if (cached?.promise) return cached.promise;

    const promise = fetch(cfg.url, { cache: 'force-cache' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${cfg.url}`);
        return res.json();
      })
      .then((data) => {
        boundaryCache.set(tier, { data, promise: null });
        return data;
      })
      .catch((err) => {
        boundaryCache.delete(tier);
        throw err;
      });
    boundaryCache.set(tier, { data: null, promise });
    return promise;
  }

  function ringBboxArea(ring) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const x = ring[i][0];
      const y = ring[i][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX)) return null;
    return { area: (maxX - minX) * (maxY - minY), center: [(minY + maxY) / 2, (minX + maxX) / 2] };
  }

  function getFeatureLabelLatLng(feature) {
    const geom = feature?.geometry;
    if (!geom || !geom.coordinates) return null;
    if (geom.type === 'Polygon' && geom.coordinates[0]) {
      return ringBboxArea(geom.coordinates[0])?.center || null;
    }
    if (geom.type === 'MultiPolygon') {
      let best = null;
      for (let i = 0; i < geom.coordinates.length; i++) {
        const ring = geom.coordinates[i]?.[0];
        if (!ring) continue;
        const info = ringBboxArea(ring);
        if (info && (!best || info.area > best.area)) best = info;
      }
      return best?.center || null;
    }
    return null;
  }

  function buildBoundaryLabelItems(data, tier) {
    const cfg = BOUNDARY_CONFIG[tier];
    const items = [];
    const features = data?.features || [];
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      const name = (f.properties?.shapeName || '').trim();
      if (!name) continue;
      const latlng = getFeatureLabelLatLng(f);
      if (!latlng) continue;
      const marker = L.marker(latlng, {
        pane: 'boundaryLabelsPane',
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: 'gis-boundary-label-wrap',
          html: `<span class="${cfg.labelClass}">${esc(name)}</span>`,
          iconSize: [0, 0],
        }),
      });
      items.push({ latlng, marker });
    }
    return items;
  }

  function buildBoundaryLineLayer(data, tier, renderer, baseKey) {
    const cfg = BOUNDARY_CONFIG[tier];
    const strokeColor = baseKey === 'satellite' && cfg.satColor ? cfg.satColor : cfg.color;
    const layers = [];
    if (cfg.casingColor && cfg.casingWeight) {
      layers.push(
        L.geoJSON(data, {
          pane: cfg.pane,
          renderer,
          interactive: false,
          smoothFactor: 0.5,
          style: () => ({
            color: cfg.casingColor,
            weight: cfg.casingWeight,
            opacity: 0.65,
            fill: false,
            lineJoin: 'round',
            lineCap: 'round',
          }),
        })
      );
    }
    const mainLayer = L.geoJSON(data, {
      pane: cfg.pane,
      renderer,
      interactive: false,
      smoothFactor: 0.5,
      style: () => ({
        color: strokeColor,
        weight: cfg.weight,
        opacity: cfg.opacity,
        fill: false,
        lineJoin: 'round',
        lineCap: 'round',
      }),
    });
    layers.push(mainLayer);
    const group = L.layerGroup(layers);
    group._mainGeoLayer = mainLayer;
    return group;
  }

  function updateBoundaryLabelVisibility(inst) {
    if (!inst || !inst.map || !inst.boundaries) return;
    const zoom = inst.map.getZoom();
    const bounds = inst.map.getBounds().pad(0.15);

    Object.keys(BOUNDARY_CONFIG).forEach((tier) => {
      const cfg = BOUNDARY_CONFIG[tier];
      const st = inst.boundaries[tier];
      if (!st || !st.labelLayer) return;

      const shouldShow = st.enabled && zoom >= cfg.minLabelZoom;
      if (!shouldShow) {
        if (inst.map.hasLayer(st.labelLayer)) inst.map.removeLayer(st.labelLayer);
        return;
      }

      if (cfg.viewportLabels) {
        st.labelLayer.clearLayers();
        const items = st.labelItems || [];
        for (let i = 0; i < items.length; i++) {
          if (bounds.contains(items[i].latlng)) {
            st.labelLayer.addLayer(items[i].marker);
          }
        }
      }

      if (!inst.map.hasLayer(st.labelLayer)) {
        st.labelLayer.addTo(inst.map);
      }
    });
  }

  function updateMarkerVisibility(inst) {
    if (!inst || !inst.map) return;
    const zoom = inst.map.getZoom();
    const shouldShow = zoom >= (inst.minMarkerZoom ?? MIN_MARKER_ZOOM);

    if (inst.boreholeLayer) {
      const hasBh = inst.map.hasLayer(inst.boreholeLayer);
      if (shouldShow && !hasBh) inst.boreholeLayer.addTo(inst.map);
      else if (!shouldShow && hasBh) inst.map.removeLayer(inst.boreholeLayer);
    }

    if (inst.surveyLayer) {
      const wantSurvey = shouldShow && inst.surveysVisible !== false;
      const hasSrv = inst.map.hasLayer(inst.surveyLayer);
      if (wantSurvey && !hasSrv) inst.surveyLayer.addTo(inst.map);
      else if (!wantSurvey && hasSrv) inst.map.removeLayer(inst.surveyLayer);
    }
  }

  function applyBoundaryTier(inst, tier, enabled) {
    const cfg = BOUNDARY_CONFIG[tier];
    if (!inst || !inst.map || !inst.boundaries || !cfg) return Promise.resolve();
    const st = inst.boundaries[tier];
    st.enabled = Boolean(enabled);

    if (!st.enabled) {
      if (st.lineLayer && inst.map.hasLayer(st.lineLayer)) inst.map.removeLayer(st.lineLayer);
      if (st.labelLayer && inst.map.hasLayer(st.labelLayer)) inst.map.removeLayer(st.labelLayer);
      return Promise.resolve();
    }

    if (st.lineLayer) {
      if (!inst.map.hasLayer(st.lineLayer)) st.lineLayer.addTo(inst.map);
      updateBoundaryLabelVisibility(inst);
      return Promise.resolve();
    }

    return fetchBoundaryGeoJson(tier).then((data) => {
      // Guard against tier toggled off or map destroyed while fetching
      if (!inst.map || !inst.boundaries[tier]) return;
      if (!st.lineLayer) {
        st.lineLayer = buildBoundaryLineLayer(data, tier, inst.boundaryRenderers[tier], inst.baseKey);
        st.labelItems = buildBoundaryLabelItems(data, tier);
        st.labelLayer = cfg.viewportLabels
          ? L.layerGroup()
          : L.layerGroup(st.labelItems.map((it) => it.marker));
      }
      if (st.enabled) {
        if (!inst.map.hasLayer(st.lineLayer)) st.lineLayer.addTo(inst.map);
        updateBoundaryLabelVisibility(inst);
      }
    });
  }

  function setBoundaryTier(containerId, tier, enabled) {
    const inst = instances.get(containerId);
    if (!inst || !inst.map || !inst.boundaries) return Promise.resolve();
    return applyBoundaryTier(inst, tier, enabled);
  }

  function setAllBoundaries(containerId, enabled) {
    const inst = instances.get(containerId);
    if (!inst || !inst.map || !inst.boundaries) return Promise.resolve();
    if (!enabled) {
      return Promise.all(
        Object.keys(BOUNDARY_CONFIG).map((tier) => applyBoundaryTier(inst, tier, false))
      );
    }
    return Promise.all([
      applyBoundaryTier(inst, 'adm1', true),
      applyBoundaryTier(inst, 'adm2', true),
    ]);
  }

  function getBoundaryState(containerId) {
    const inst = instances.get(containerId);
    if (!inst || !inst.boundaries) return null;
    const out = {};
    Object.keys(BOUNDARY_CONFIG).forEach((tier) => {
      out[tier] = Boolean(inst.boundaries[tier]?.enabled);
    });
    return out;
  }

  function ensureInstance(containerId, options = {}) {
    const el = document.getElementById(containerId);
    if (!el) return null;

    if (!hasLeaflet()) {
      return { offline: true, el };
    }

    let inst = instances.get(containerId);
    if (inst && inst.el === el) {
      return inst;
    }

    if (inst && inst.map) {
      inst.map.remove();
      instances.delete(containerId);
    }

    el.innerHTML = '';
    const map = L.map(el, {
      center: TZ_CENTER,
      zoom: options.zoom ?? TZ_ZOOM,
      zoomControl: false,
      preferCanvas: true,
    });

    // Dedicated ordered non-interactive panes: ADM3 (bottom) < ADM2 < ADM1 (top) < labels < markers (600)
    [
      ['boundaryAdm3Pane', '340'],
      ['boundaryAdm2Pane', '345'],
      ['boundaryAdm1Pane', '350'],
      ['boundaryLabelsPane', '380'],
    ].forEach(([name, z]) => {
      const p = map.createPane(name);
      p.style.zIndex = z;
      p.style.pointerEvents = 'none';
    });

    const boundaryRenderers = {
      adm3: L.canvas({ pane: 'boundaryAdm3Pane', padding: 0.5 }),
      adm2: L.canvas({ pane: 'boundaryAdm2Pane', padding: 0.5 }),
      adm1: L.canvas({ pane: 'boundaryAdm1Pane', padding: 0.5 }),
    };

    if (options.zoomControl !== false) {
      L.control.zoom({ position: 'topright' }).addTo(map);
    }
    if (options.scaleControl !== false) {
      L.control.scale({ position: 'bottomright', imperial: false, maxWidth: 110 }).addTo(map);
    }

    const baseKey = options.basemap || 'street';
    el.classList.toggle('is-sat', baseKey === 'satellite');
    const baseGroup = makeBasemapGroup(baseKey).addTo(map);
    const boreholeLayer = L.layerGroup().addTo(map);
    const surveyLayer = L.layerGroup().addTo(map);
    const overlayLayer = L.layerGroup().addTo(map);

    const coordsEl = options.coordsElId ? document.getElementById(options.coordsElId) : null;
    if (coordsEl) {
      map.on('mousemove', (ev) => {
        coordsEl.textContent = `${ev.latlng.lat.toFixed(5)}, ${ev.latlng.lng.toFixed(5)}`;
      });
      map.on('mouseout', () => {
        coordsEl.textContent = 'Move cursor over map';
      });
    }

    bindCopyHandlers(el);

    const boundaries = {};
    Object.keys(BOUNDARY_CONFIG).forEach((tier) => {
      boundaries[tier] = { enabled: false, lineLayer: null, labelLayer: null, labelItems: null };
    });

    inst = {
      el,
      map,
      baseKey,
      baseGroup,
      boundaryRenderers,
      boundaries,
      boreholeLayer,
      surveyLayer,
      overlayLayer,
      minMarkerZoom: options.minMarkerZoom ?? MIN_MARKER_ZOOM,
      surveysVisible: true,
      markersById: new Map(),
      selectedId: null,
      boreholes: [],
      surveys: [],
    };
    instances.set(containerId, inst);

    map.on('zoomend moveend', () => {
      updateBoundaryLabelVisibility(inst);
      updateMarkerVisibility(inst);
    });
    updateMarkerVisibility(inst);

    if (options.boundaries !== false) {
      const defaultTiers = Object.keys(BOUNDARY_CONFIG).filter((t) => BOUNDARY_CONFIG[t].defaultOn);
      const runIdle = (fn) => {
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(fn, { timeout: 1500 });
        } else {
          setTimeout(fn, 450);
        }
      };
      // Defer & chain boundary GeoJSON fetches sequentially so tiles and markers render fast first.
      const loadNext = (idx) => {
        if (idx >= defaultTiers.length || !inst.map) return;
        const tier = defaultTiers[idx];
        applyBoundaryTier(inst, tier, true)
          .catch((err) => {
            console.warn(`Boundary tier ${tier} failed to load:`, err);
          })
          .finally(() => runIdle(() => loadNext(idx + 1)));
      };
      runIdle(() => loadNext(0));
    }

    return inst;
  }

  function setBasemap(containerId, key) {
    const inst = instances.get(containerId);
    if (!inst || !BASEMAPS[key] || inst.baseKey === key) return;
    inst.map.removeLayer(inst.baseGroup);
    inst.baseGroup = makeBasemapGroup(key).addTo(inst.map);
    inst.baseGroup._baseTile?.bringToBack?.();
    inst.baseKey = key;
    inst.el.classList.toggle('is-sat', key === 'satellite');

    // Adapt ADM3 line color for Satellite legibility
    const adm3 = inst.boundaries?.adm3;
    const cfg3 = BOUNDARY_CONFIG.adm3;
    if (adm3?.lineLayer?._mainGeoLayer) {
      adm3.lineLayer._mainGeoLayer.setStyle({
        color: key === 'satellite' ? cfg3.satColor : cfg3.color,
      });
    }
    updateBoundaryLabelVisibility(inst);
    invalidate(containerId);
  }

  function invalidate(containerId) {
    const inst = instances.get(containerId);
    if (!inst || !inst.map) return;
    setTimeout(() => inst.map.invalidateSize(), 60);
    setTimeout(() => inst.map.invalidateSize(), 260);
    setTimeout(() => inst.map.invalidateSize(), 420);
  }

  function fitAll(containerId, padding = [36, 36]) {
    const inst = instances.get(containerId);
    if (!inst || !inst.map) return;
    const pts = [];
    inst.boreholes.forEach((b) => {
      if (isValidGeoPoint(b.latitude, b.longitude)) pts.push([Number(b.latitude), Number(b.longitude)]);
    });
    inst.surveys.forEach((s) => {
      if (isValidGeoPoint(s.latitude, s.longitude)) pts.push([Number(s.latitude), Number(s.longitude)]);
    });
    if (pts.length === 1) {
      inst.map.setView(pts[0], 14, { animate: true });
    } else if (pts.length > 1) {
      inst.map.fitBounds(L.latLngBounds(pts), { padding, maxZoom: 14, animate: true });
    } else {
      inst.map.setView(TZ_CENTER, TZ_ZOOM, { animate: true });
    }
  }

  function renderBoreholes(containerId, boreholes, options = {}) {
    const el = document.getElementById(containerId);
    if (!el) return;

    const valid = (boreholes || []).filter((b) => isValidGeoPoint(b.latitude, b.longitude));

    if (!hasLeaflet()) {
      window.Charts?.renderTanzaniaBoreholeMap(el, valid, options.onSelect);
      return;
    }

    const inst = ensureInstance(containerId, options);
    if (!inst || inst.offline) return;

    inst.boreholes = valid;
    inst.boreholeLayer.clearLayers();
    inst.markersById.clear();

    valid.forEach((b) => {
      const lat = Number(b.latitude);
      const lon = Number(b.longitude);
      const key = b.recordKey || b.boreholeId;
      const isSelected = inst.selectedId === key;
      const marker = L.marker([lat, lon], {
        icon: createBoreholeIcon(b.status, isSelected, b.surveyType),
        title: `${b.boreholeId}${b.surveyType ? ` (${b.surveyType})` : ''} — ${b.name || ''}`,
        zIndexOffset: surveyTypeZOffset(b.surveyType, isSelected),
      });

      const bhPhotos = (Array.isArray(b.photos) && b.photos.length ? b.photos : options.photosByBorehole?.get?.(b.boreholeId)) || [];
      const popupHtml = b.surveyObj ? buildSurveyPopupHtml({ ...b.surveyObj, photos: bhPhotos }) : buildBoreholePopupHtml(b, bhPhotos);
      marker.bindPopup(popupHtml, { maxWidth: 290, className: 'gis-leaflet-popup' });
      marker.on('click', () => {
        selectBorehole(containerId, key, { fly: false, openPopup: false });
        if (options.onSelect) options.onSelect(b);
      });

      marker.addTo(inst.boreholeLayer);
      inst.markersById.set(key, { marker, data: b });
    });

    if (options.fit !== false) {
      fitAll(containerId);
    }
    updateMarkerVisibility(inst);
    invalidate(containerId);
  }

  function renderSurveyPoints(containerId, surveys, options = {}) {
    const inst = instances.get(containerId);
    if (!inst || inst.offline) return;

    inst.surveyLayer.clearLayers();
    const valid = (surveys || []).filter((s) => isValidGeoPoint(s.latitude, s.longitude));
    inst.surveysVisible = options.visible !== false;
    inst.surveys = options.visible === false ? [] : valid;

    if (options.visible === false) {
      updateMarkerVisibility(inst);
      return;
    }

    valid.forEach((s) => {
      const marker = L.marker([Number(s.latitude), Number(s.longitude)], {
        icon: createSurveyPinIcon(s.surveyType),
        title: `${s.surveyId} (${s.surveyType})`,
        zIndexOffset: surveyTypeZOffset(s.surveyType, false),
      });
      marker.bindPopup(buildSurveyPopupHtml(s), { maxWidth: 280, className: 'gis-leaflet-popup' });
      marker.addTo(inst.surveyLayer);
    });
    updateMarkerVisibility(inst);
  }

  function selectBorehole(containerId, boreholeId, opts = {}) {
    const inst = instances.get(containerId);
    if (!inst || inst.offline) return;

    if (inst.selectedId && inst.markersById.has(inst.selectedId)) {
      const prev = inst.markersById.get(inst.selectedId);
      prev.marker.setIcon(createBoreholeIcon(prev.data.status, false, prev.data.surveyType));
      prev.marker.setZIndexOffset(surveyTypeZOffset(prev.data.surveyType, false));
    }

    inst.selectedId = boreholeId;
    const target = inst.markersById.get(boreholeId);
    if (!target) return;

    target.marker.setIcon(createBoreholeIcon(target.data.status, true, target.data.surveyType));
    target.marker.setZIndexOffset(500);

    if (opts.fly !== false) {
      const targetZoom = Math.max(inst.map.getZoom(), 11);
      inst.map.flyTo(target.marker.getLatLng(), targetZoom, { duration: 0.65 });
    }
    if (opts.openPopup !== false) {
      target.marker.openPopup();
    }
  }

  function renderSurveyDetailMap(containerId, survey, borehole) {
    const el = document.getElementById(containerId);
    if (!el) return;

    const sLat = Number(survey?.latitude);
    const sLon = Number(survey?.longitude);
    if (!Number.isFinite(sLat) || !Number.isFinite(sLon)) {
      el.innerHTML = '<div class="empty-state">No GPS coordinates recorded for this submission.</div>';
      return;
    }

    if (!hasLeaflet()) {
      el.innerHTML = `<div class="empty-state">GPS: <code>${sLat.toFixed(6)}, ${sLon.toFixed(6)}</code> (map tiles unavailable offline)</div>`;
      return;
    }

    // Always recreate cleanly inside modal to avoid stale container size
    const prev = instances.get(containerId);
    if (prev?.map) {
      prev.map.remove();
      instances.delete(containerId);
    }

    const inst = ensureInstance(containerId, {
      basemap: 'satellite',
      zoom: 17,
      scaleControl: true,
      zoomControl: true,
      boundaries: false,
    });
    if (!inst) return;

    const pts = [[sLat, sLon]];

    // Draw GPS accuracy circle
    const acc = Number(survey.gpsAccuracy) || 0;
    if (acc > 0 && acc < 200) {
      L.circle([sLat, sLon], {
        radius: acc,
        color: '#38bdf8',
        weight: 1.5,
        fillColor: '#38bdf8',
        fillOpacity: 0.14,
      }).addTo(inst.overlayLayer);
    }

    // If borehole reference exists, draw offset line + borehole marker
    const bLat = Number(borehole?.latitude);
    const bLon = Number(borehole?.longitude);
    if (Number.isFinite(bLat) && Number.isFinite(bLon)) {
      pts.push([bLat, bLon]);
      L.polyline([[bLat, bLon], [sLat, sLon]], {
        color: '#f8fafc',
        weight: 2,
        dashArray: '5,5',
      }).addTo(inst.overlayLayer);

      L.marker([bLat, bLon], {
        icon: createBoreholeIcon(borehole.status || 'Active', false),
        title: `Reference BH: ${borehole.boreholeId}`,
      })
        .bindPopup(`<div class="gis-popup"><div class="gis-popup-id">Reference Borehole</div><div class="gis-popup-name">${esc(borehole.boreholeId)}</div><div class="small muted">${bLat.toFixed(6)}, ${bLon.toFixed(6)}</div></div>`)
        .addTo(inst.overlayLayer);
    }

    L.marker([sLat, sLon], {
      icon: createSurveyPinIcon(survey.surveyType),
      title: `Submitted GPS: ${survey.surveyId}`,
      zIndexOffset: 200,
    })
      .bindPopup(`<div class="gis-popup"><div class="gis-popup-id">Submitted GPS</div><div class="gis-popup-name">${esc(survey.surveyId)}</div><div class="small muted">${sLat.toFixed(6)}, ${sLon.toFixed(6)} (±${acc.toFixed(1)}m)</div></div>`)
      .addTo(inst.overlayLayer);

    if (pts.length > 1) {
      const dist = Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]);
      if (dist > 0.0001) {
        inst.map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 18 });
      } else {
        inst.map.setView([sLat, sLon], 18);
      }
    } else {
      inst.map.setView([sLat, sLon], 17);
    }

    invalidate(containerId);
  }

  return {
    BASEMAPS,
    setBasemap,
    setBoundaryTier,
    setAllBoundaries,
    getBoundaryState,
    invalidate,
    fitAll,
    renderBoreholes,
    renderSurveyPoints,
    selectBorehole,
    renderSurveyDetailMap,
    hasLeaflet,
  };
})();
