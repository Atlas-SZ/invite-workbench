(() => {
  const STORAGE_KEY = "invite-workbench-state-v1";
  const DEFAULT_STATE = {
    workflowVersion: 2,
    currentStep: 0,
    currentView: "invite",
    menuFilter: "全部",
    activePackageId: 1,
    restaurant: {
      name: "",
      branch: "",
      address: "",
      phone: "",
      contactName: "",
      contactTitle: "",
      contactPhone: "",
      mapUrl: "",
      metro: "",
      logo: "",
      heroImage: "",
      backgroundImage: "",
      backgroundColor: "#f5f0e8",
      shareBackground: "",
      environmentImages: []
    },
    dishes: [
      {
        id: 1,
        name: "浓汤花胶鸡煲翅",
        description: "花胶与老鸡慢火熬制，汤鲜浓郁。",
        price: "¥268",
        category: "招牌菜",
        image: "",
        contentHtml: "<p>花胶与老鸡慢火熬制，汤鲜浓郁。</p>"
      },
      {
        id: 2,
        name: "龙虾汤泡饭",
        description: "龙虾浓汤配脆米，鲜香开胃。",
        price: "¥198",
        category: "主食",
        image: "",
        contentHtml: "<p>龙虾浓汤配脆米，鲜香开胃。</p>"
      },
      {
        id: 3,
        name: "时令大闸蟹",
        description: "雄蟹四両半 / 雌蟹三両半，按只供应。",
        price: "¥159",
        category: "海鲜",
        image: "",
        contentHtml: "<p>雄蟹四両半 / 雌蟹三両半，按只供应。</p>"
      }
    ],
    categories: ["招牌菜", "海鲜", "主食"],
    menuPackages: [
      { id: 1, name: "默认套餐", description: "从现有菜单自动整理的套餐", price: "", dishIds: [1, 2, 3] }
    ],
    copy: {
      title: "诚邀您莅临",
      greeting: "尊敬的「贵宾」您好！",
      bodyHtml: "<p>诚邀您莅临用餐，期待与您相聚。</p>",
      closing: "感谢您的光临，祝您生活愉快！"
    },
    guest: {
      name: "",
      date: "",
      arrivalDate: "",
      time: "",
      partySize: "",
      table: "",
      note: "",
      packageId: 1,
      dishIds: []
    },
    template: "classic",
    settings: {
      domain: "",
      ossPrefix: "invitations",
      expiryMonths: 6,
      cosBucket: "",
      cosRegion: "",
      cosPublicBaseUrl: "",
      appName: "邀请函工作台",
      appTagline: "LOCAL PUBLISHER",
      appMark: "食",
      workspaceLabel: "本地项目",
      operatorName: "",
      operatorRole: ""
    },
    history: []
  };

  // Drafts saved by older versions are repaired on load: the greeting is kept
  // in sync with the guest name and missing fields are filled from defaults.
  const AUTO_GREETING = /^尊敬的「[^」]*」您好！$/;
  const HISTORY_PAGE_SIZE = 8;
  const DISH_PAGE_SIZE = 10;
  const PACKAGE_PAGE_SIZE = 6;
  // Filename is a hash of the invitation identity, so links never contain the
  // guest name. Cached per identity to keep the publish step in sync.
  const PUBLISH_HASH_CACHE = { identity: "", hash: "", path: "" };

  const state = hydrateState(null);
  state.modal = null;
  state.publishing = false;
  state.publishProgress = null;
  state.saveTimer = null;
  state.cosStatus = null;
  state.ready = false;
  state.dataSize = 0;
  state.recordCount = 0;
  state.latestRecord = null;
  state.records = { items: [], total: 0, page: 1, pageSize: HISTORY_PAGE_SIZE, pages: 1, loading: false };
  state.dishPage = 1;
  state.packagePage = 1;
  state.dishQuery = "";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function hydrateState(rawState, options = {}) {
    try {
      const storedState = rawState && typeof rawState === "object" ? clone(rawState) : {};
      const hasStoredState = Boolean(rawState && typeof rawState === "object" && Object.keys(rawState).length);
      // Only the legacy browser draft needs the old step renumbering; SQLite
      // already stores the current shape, so running it there would rewind steps.
      if (options.legacyStorage && storedState.workflowVersion !== DEFAULT_STATE.workflowVersion) {
        const previousStep = Number(storedState.currentStep) || 0;
        if (previousStep === 1 && storedState.currentView === "invite") {
          storedState.currentView = "dishes";
          storedState.currentStep = 0;
        } else {
          storedState.currentStep = previousStep >= 2 ? previousStep - 1 : 0;
        }
        storedState.workflowVersion = DEFAULT_STATE.workflowVersion;
      }
      const hydrated = mergeDeep(clone(DEFAULT_STATE), storedState);
      // Older drafts have no dish library: do not mix the sample dishes into
      // them, and rebuild packages from their embedded items instead.
      if (hasStoredState) {
        if (!Array.isArray(storedState.dishes)) hydrated.dishes = [];
        if (!Array.isArray(storedState.menuPackages) || !storedState.menuPackages.length) hydrated.menuPackages = [];
      }
      migrateLegacyContent(hydrated);
      return normalizeMenuState(hydrated);
    } catch (error) {
      console.error("hydrateState failed, falling back to defaults", error);
      return normalizeMenuState(clone(DEFAULT_STATE));
    }
  }

  function migrateLegacyContent(hydrated) {
    hydrated.guest = hydrated.guest || {};
    if (!String(hydrated.guest.arrivalDate || "").trim()) hydrated.guest.arrivalDate = hydrated.guest.date || "";

    hydrated.settings = hydrated.settings && typeof hydrated.settings === "object" ? hydrated.settings : {};
    const configuredDomain = String(hydrated.settings.domain || "").trim();
    if (!configuredDomain || configuredDomain.includes("invite.example.com")) {
      hydrated.settings.domain = DEFAULT_STATE.settings.domain;
    }
    hydrated.settings.cosPublicBaseUrl = String(hydrated.settings.cosPublicBaseUrl || "").trim();

    hydrated.copy = hydrated.copy || {};
    if (hydrated.guest.name && AUTO_GREETING.test(hydrated.copy.greeting || "")) {
      hydrated.copy.greeting = `尊敬的「${hydrated.guest.name}」您好！`;
    }

    // Earlier builds published against the placeholder domain, so the stored
    // link is wrong even though the object did reach COS. Point it at the
    // configured bucket domain instead of dropping the record.
    const publicBase = String(hydrated.settings?.cosPublicBaseUrl || "").replace(/\/$/, "");
    hydrated.history = (Array.isArray(hydrated.history) ? hydrated.history : [])
      .map((record) => {
        if (!record || !record.url) return null;
        if (/^https?:\/\/invite\.example\.com/i.test(record.url)) {
          if (!publicBase) return null;
          record.url = record.url.replace(/^https?:\/\/invite\.example\.com/i, publicBase);
        }
        if (!record.hash) {
          const fileName = decodeURIComponent(String(record.url).split("/").pop() || "").replace(/\.html$/i, "");
          if (/^[0-9a-f]{16}$/i.test(fileName)) {
            record.hash = fileName;
          } else {
            record.hash = "";
            record.legacy = true;
          }
        }
        // Records no longer keep an HTML snapshot; rebuild it on demand.
        delete record.html;
        return record;
      })
      .filter(Boolean);
    return hydrated;
  }

  function dishSignature(dish) {
    return [dish.name || "", dish.price || "", dish.category || ""].join("|");
  }

  function nextDishId(dishes) {
    const list = Array.isArray(dishes) ? dishes : [...dishes.values()];
    const maxId = list.reduce((top, dish) => Math.max(top, Number(dish.id) || 0), 0);
    return Math.max(Date.now(), maxId + 1);
  }

  // Old drafts stored dish copies inside each package. Fold them into the
  // shared library, reusing identical dishes instead of duplicating them.
  function absorbDish(library, item) {
    const price = item.price == null || item.price === "时价" ? "" : String(item.price);
    const incoming = { ...item, price };
    const signature = dishSignature(incoming);
    for (const dish of library.values()) {
      if (dishSignature(dish) === signature) return dish.id;
    }
    let id = Number(item.id);
    if (!Number.isFinite(id) || library.has(id)) id = nextDishId(library);
    library.set(id, { ...incoming, id });
    return id;
  }

  function normalizeMenuState(hydrated) {
    hydrated.currentStep = Math.max(0, Math.min(3, Number(hydrated.currentStep) || 0));
    hydrated.restaurant = hydrated.restaurant && typeof hydrated.restaurant === "object" ? hydrated.restaurant : {};
    hydrated.restaurant.environmentImages = Array.isArray(hydrated.restaurant.environmentImages) ? hydrated.restaurant.environmentImages : [];
    hydrated.guest = hydrated.guest && typeof hydrated.guest === "object" ? hydrated.guest : {};

    const library = new Map();
    (Array.isArray(hydrated.dishes) ? hydrated.dishes : []).forEach((dish) => {
      if (!dish || typeof dish !== "object") return;
      const id = Number(dish.id);
      if (!Number.isFinite(id)) return;
      library.set(id, { ...dish, id, price: dish.price == null || dish.price === "时价" ? "" : String(dish.price) });
    });

    const legacyItems = Array.isArray(hydrated.menuItems) ? hydrated.menuItems : [];
    let packages = Array.isArray(hydrated.menuPackages) ? hydrated.menuPackages.slice() : [];
    if (!packages.length) {
      packages = [{ id: 1, name: "默认套餐", description: "从现有菜单自动整理的套餐", price: "", items: legacyItems }];
    }
    hydrated.menuPackages = packages.map((menuPackage, index) => {
      const id = Number(menuPackage.id) || Date.now() + index;
      const dishIds = Array.isArray(menuPackage.dishIds)
        ? menuPackage.dishIds.map(Number).filter((dishId) => library.has(dishId))
        : (Array.isArray(menuPackage.items) ? menuPackage.items : []).map((item) => absorbDish(library, item));
      return {
        id,
        name: menuPackage.name || `套餐 ${index + 1}`,
        description: menuPackage.description || "",
        price: menuPackage.price == null ? "" : String(menuPackage.price),
        dishIds: [...new Set(dishIds)]
      };
    });
    hydrated.dishes = [...library.values()].map((dish) => ({ ...dish, category: String(dish.category || "").trim() }));
    delete hydrated.menuItems;
    // Categories are free-form: keep declared order, then append any category
    // that a dish still references so it stays editable.
    const declaredCategories = Array.isArray(hydrated.categories)
      ? hydrated.categories.map((category) => String(category || "").trim()).filter(Boolean)
      : [];
    hydrated.categories = [...new Set([...declaredCategories, ...hydrated.dishes.map((dish) => dish.category).filter(Boolean)])];
    if (hydrated.menuFilter && hydrated.menuFilter !== "全部" && hydrated.menuFilter !== "未分类" && !hydrated.categories.includes(hydrated.menuFilter)) {
      hydrated.menuFilter = "全部";
    }
    if (!hydrated.menuPackages.length) {
      hydrated.menuPackages = [{ id: 1, name: "默认套餐", description: "", price: "", dishIds: [] }];
    }

    const packageIds = hydrated.menuPackages.map((menuPackage) => menuPackage.id);
    if (!packageIds.includes(Number(hydrated.activePackageId))) hydrated.activePackageId = packageIds[0];
    // packageId 0 means "no package": a guest can get an a-la-carte menu, a
    // package plus extra dishes, or no menu at all.
    const guestPackageId = Number(hydrated.guest.packageId);
    if (!Number.isFinite(guestPackageId) || (guestPackageId !== 0 && !packageIds.includes(guestPackageId))) {
      hydrated.guest.packageId = packageIds[0] ?? 0;
    }
    const knownDishIds = new Set(hydrated.dishes.map((dish) => dish.id));
    hydrated.guest.dishIds = Array.isArray(hydrated.guest.dishIds)
      ? [...new Set(hydrated.guest.dishIds.map(Number).filter((id) => knownDishIds.has(id)))]
      : [];
    return hydrated;
  }

  function getMenuPackage(id) {
    const packageId = Number(id);
    return state.menuPackages.find((menuPackage) => menuPackage.id === packageId) || null;
  }

  function getActiveMenuPackage() {
    return getMenuPackage(state.activePackageId) || state.menuPackages[0];
  }

  function getGuestMenuPackage() {
    const packageId = Number(state.guest.packageId);
    return packageId ? getMenuPackage(packageId) : null;
  }

  // The menu shown on an invitation is the package (if any) plus the dishes
  // picked for this guest. Both are optional; an empty result is valid.
  function getGuestMenuDishes() {
    const menuPackage = getGuestMenuPackage();
    const seen = new Set();
    const dishes = [];
    const push = (id) => {
      const dish = getDish(id);
      if (!dish || seen.has(Number(dish.id))) return;
      seen.add(Number(dish.id));
      dishes.push(dish);
    };
    (menuPackage?.dishIds || []).forEach(push);
    (Array.isArray(state.guest.dishIds) ? state.guest.dishIds : []).forEach(push);
    return dishes;
  }

  function getDish(id) {
    const dishId = Number(id);
    return state.dishes.find((dish) => dish.id === dishId) || null;
  }

  function getPackageDishes(menuPackage) {
    if (!menuPackage) return [];
    return (menuPackage.dishIds || []).map((id) => getDish(id)).filter(Boolean);
  }

  function packagesUsingDish(dishId) {
    const id = Number(dishId);
    return state.menuPackages.filter((menuPackage) => (menuPackage.dishIds || []).includes(id));
  }

  function mergeDeep(target, source) {
    if (!source || typeof source !== "object") return target;
    Object.entries(source).forEach(([key, value]) => {
      if (value && typeof value === "object" && !Array.isArray(value) && target[key] && typeof target[key] === "object") {
        mergeDeep(target[key], value);
      } else if (value !== undefined) {
        target[key] = value;
      }
    });
    return target;
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  function updateStorageMeter() {
    const label = $(".storage-head strong");
    if (label) label.textContent = formatBytes(state.dataSize);
  }

  function updateBranding() {
    const settings = state.settings || {};
    const appName = String(settings.appName || "").trim() || "邀请函工作台";
    const appTagline = String(settings.appTagline || "").trim();
    document.title = appName;
    const brandName = $("[data-brand-name]");
    if (brandName) brandName.textContent = appName;
    const brandMark = $("[data-brand-mark]");
    if (brandMark) brandMark.textContent = String(settings.appMark || "").trim().charAt(0) || "食";
    const brandSub = $("[data-brand-sub]");
    if (brandSub) {
      brandSub.textContent = appTagline;
      brandSub.style.display = appTagline ? "" : "none";
    }

    const restaurantName = String(state.restaurant.name || "").trim();
    const branch = String(state.restaurant.branch || "").trim();
    const workspaceLabel = String(settings.workspaceLabel || "").trim();
    const workspaceName = $("[data-workspace-name]");
    if (workspaceName) workspaceName.textContent = restaurantName || "未命名店铺";
    const workspaceBranch = $("[data-workspace-branch]");
    if (workspaceBranch) workspaceBranch.textContent = [branch, workspaceLabel].filter(Boolean).join(" · ") || "本地工作区";
    const workspaceAvatar = $("[data-workspace-avatar]");
    if (workspaceAvatar) workspaceAvatar.textContent = restaurantName.charAt(0) || "店";

    const operatorName = String(settings.operatorName || "").trim();
    const operatorNameNode = $("[data-operator-name]");
    if (operatorNameNode) operatorNameNode.textContent = operatorName || "管理员";
    const operatorRole = String(settings.operatorRole || "").trim();
    const operatorRoleNode = $("[data-operator-role]");
    if (operatorRoleNode) {
      operatorRoleNode.textContent = operatorRole;
      operatorRoleNode.style.display = operatorRole ? "" : "none";
    }
    const operatorAvatar = $("[data-operator-avatar]");
    if (operatorAvatar) operatorAvatar.textContent = (operatorName || "管理员").charAt(0);
  }

  function serializeState(source = state) {
    return {
      workflowVersion: DEFAULT_STATE.workflowVersion,
      restaurant: source.restaurant,
      copy: source.copy,
      template: source.template,
      guest: source.guest,
      settings: source.settings,
      activePackageId: source.activePackageId,
      currentStep: source.currentStep,
      currentView: source.currentView,
      menuFilter: source.menuFilter,
      categories: source.categories,
      dishes: source.dishes,
      menuPackages: source.menuPackages
    };
  }

  let saveTimerId = null;

  function persist() {
    if (!state.ready) return;
    updateBranding();
    clearTimeout(saveTimerId);
    saveTimerId = setTimeout(saveStateNow, 250);
  }

  async function saveStateNow() {
    saveTimerId = null;
    try {
      const result = await apiJson("/api/state", { method: "PUT", body: JSON.stringify({ state: serializeState() }) });
      if (typeof result.sizeBytes === "number") {
        state.dataSize = result.sizeBytes;
        updateStorageMeter();
      }
    } catch (error) {
      showToast(`保存到数据库失败：${error.message}`, "error");
    }
  }

  window.addEventListener("pagehide", () => {
    if (!saveTimerId) return;
    clearTimeout(saveTimerId);
    saveTimerId = null;
    try {
      fetch("/api/state", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: serializeState() }),
        keepalive: true
      });
    } catch (error) {
      // Best effort only.
    }
  });

  function markSaved() {
    const label = $(".save-state");
    if (!label) return;
    label.innerHTML = "<i></i> 正在保存…";
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      label.innerHTML = "<i></i> 已自动保存";
    }, 420);
  }

  function saveAndRefreshPreview() {
    persist();
    markSaved();
    renderPhonePreview();
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function sanitizeHtml(value) {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = String(value || "");
    wrapper.querySelectorAll("script,style,iframe,object,embed,form").forEach((node) => node.remove());
    wrapper.querySelectorAll("*").forEach((node) => {
      Array.from(node.attributes).forEach((attribute) => {
        if (attribute.name.toLowerCase().startsWith("on") || attribute.name.toLowerCase() === "style") {
          node.removeAttribute(attribute.name);
        }
      });
    });
    return wrapper.innerHTML;
  }

  function getPath(path) {
    return path.split(".").reduce((value, key) => value?.[key], state);
  }

  function setPath(path, value) {
    const parts = path.split(".");
    const last = parts.pop();
    const target = parts.reduce((current, key) => current[key], state);
    target[last] = value;
  }

  function formatDate(value) {
    if (!value) return "待填写";
    const date = new Date(`${value}T00:00:00`);
    if (Number.isNaN(date.getTime())) return value;
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function formatDateLong(value) {
    if (!value) return "待填写";
    const date = new Date(`${value}T00:00:00`);
    if (Number.isNaN(date.getTime())) return value;
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function addMonths(value, months) {
    const date = value ? new Date(`${value}T00:00:00`) : new Date();
    if (Number.isNaN(date.getTime())) return "待设置";
    date.setMonth(date.getMonth() + months);
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function slugify(value) {
    const cleaned = String(value || "guest").trim().toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return cleaned || "guest";
  }

  function field(path, label, options = {}) {
    const value = getPath(path);
    const type = options.type || "text";
    const id = `field-${path.replace(/[^a-z0-9]+/gi, "-")}`;
    const input = type === "textarea"
      ? `<textarea id="${id}" data-bind="${path}" ${options.placeholder ? `placeholder="${escapeHtml(options.placeholder)}"` : ""}>${escapeHtml(value)}</textarea>`
      : `<input id="${id}" type="${type}" data-bind="${path}" value="${escapeHtml(value)}" ${options.placeholder ? `placeholder="${escapeHtml(options.placeholder)}"` : ""} />`;
    return `<div class="field ${options.full ? "full" : ""}"><label for="${id}">${escapeHtml(label)}${options.required ? ' <span class="required">*</span>' : ""}</label>${input}${options.hint ? `<span class="field-hint">${escapeHtml(options.hint)}</span>` : ""}</div>`;
  }

  function uploadZone(kind, title, hint, current, multiple = false) {
    if (current && !multiple) {
      return `<div class="asset-preview"><img src="${escapeHtml(current)}" alt="${escapeHtml(title)}" /><div class="asset-meta"><strong>${escapeHtml(title)}</strong><button class="asset-remove" type="button" data-action="clear-upload" data-upload-kind="${kind}">更换图片</button></div></div>`;
    }
    if (multiple && current.length) {
      return `<div class="asset-stack">${current.map((src, index) => `<div class="asset-preview"><img src="${escapeHtml(src)}" alt="环境图片 ${index + 1}" /><div class="asset-meta"><strong>环境图 ${index + 1}</strong><button class="asset-remove" type="button" data-action="remove-environment" data-index="${index}">移除</button></div></div>`).join("")}</div><div class="upload-zone compact" data-upload="${kind}" role="button" tabindex="0" aria-label="继续添加环境图"><div class="upload-icon">＋</div><strong>继续添加环境图</strong><span>可多选图片，比例不限</span><input type="file" accept="image/*" multiple data-upload-input="${kind}" /></div>`;
    }
    return `<div class="upload-zone" data-upload="${kind}" role="button" tabindex="0" aria-label="${escapeHtml(title)}"><div class="upload-icon">⇧</div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(hint)}</span><input type="file" accept="image/*" ${multiple ? "multiple" : ""} data-upload-input="${kind}" /></div>`;
  }

  function renderStoreStep() {
    const restaurant = state.restaurant;
    return `<div class="section-heading"><div><span class="eyebrow">STEP 01 / FOUNDATION</span><h2>配置酒店与邀请函信息</h2><p>场地资料、联系人、地图和邀请函里的图片都可以在这里维护。</p></div><div class="section-actions"><button class="button secondary" data-action="save-draft">保存草稿</button><button class="button primary" data-action="next-step">下一步</button></div></div>
      <div class="form-card"><h3 class="card-title">酒店环境图片</h3><p class="field-hint">环境照片会展示在邀请函内容中。这里可以上传多张并即时预览。</p><div class="form-grid"><div class="field full">${uploadZone("environment", "上传酒店环境图片", "可拖拽或多选，支持更换和移除", restaurant.environmentImages, true)}</div></div></div>
      <div class="form-card"><h3 class="card-title">酒店与地址</h3><div class="form-grid">${field("restaurant.name", "酒店 / 场地名称", { required: true })}${field("restaurant.branch", "分店 / 场地说明")}${field("restaurant.address", "详细地址", { full: true, required: true })}${field("restaurant.mapUrl", "高德地图地址链接", { full: true, type: "url", placeholder: "粘贴高德地图分享链接", hint: "留空时会根据详细地址生成高德地图搜索链接" })}${field("restaurant.metro", "交通说明")}</div><div class="location-box"><div class="location-copy"><strong>${escapeHtml(restaurant.name || "酒店名称待填写")}</strong><span>${escapeHtml(restaurant.address || "填写地址后会显示在邀请函中")}</span><span>${escapeHtml(restaurant.metro || "补充地铁或停车说明")}</span></div><div class="location-pin">⌖</div></div></div>
      <div class="form-card"><h3 class="card-title">联系人</h3><div class="form-grid">${field("restaurant.contactName", "联系人姓名")}${field("restaurant.contactTitle", "联系人职位")}${field("restaurant.contactPhone", "联系人电话", { type: "tel" })}${field("restaurant.phone", "酒店总机", { type: "tel" })}</div></div>
      <div class="form-card"><h3 class="card-title">邀请函主视觉</h3><div class="form-grid"><div class="field"><label>酒店 Logo</label>${uploadZone("logo", "上传酒店 Logo", "PNG、JPG，比例和尺寸不限", restaurant.logo)}</div><div class="field"><label>顶部主视觉</label>${uploadZone("hero", "上传主视觉图片", "显示在邀请函顶部", restaurant.heroImage)}</div><div class="field full"><label>分享卡片背景</label>${uploadZone("share", "上传分享卡片背景", "微信分享缩略图用的横图，留空时使用主视觉", restaurant.shareBackground)}</div></div></div>
      <div class="form-card"><h3 class="card-title">邀请函页面背景</h3><p class="field-hint">设置整张邀请函的背景图片和底色，文字与内容会叠加显示。</p><div class="form-grid"><div class="field"><label>背景图片</label>${uploadZone("background", "上传背景图片", "建议使用低对比度纹理或场景照片", restaurant.backgroundImage)}</div>${field("restaurant.backgroundColor", "背景底色", { type: "color" })}</div></div>`;
  }

  function renderPackagesView() {
    const totalPackages = state.menuPackages.length;
    const packagePages = Math.max(1, Math.ceil(totalPackages / PACKAGE_PAGE_SIZE));
    const packagePage = Math.min(Math.max(1, Number(state.packagePage) || 1), packagePages);
    state.packagePage = packagePage;
    const visiblePackages = state.menuPackages.slice((packagePage - 1) * PACKAGE_PAGE_SIZE, packagePage * PACKAGE_PAGE_SIZE);
    const packageCards = visiblePackages.map((menuPackage) => {
      const packagePrice = String(menuPackage.price || "").trim();
      const dishes = getPackageDishes(menuPackage);
      const dishPreview = dishes.slice(0, 4).map((item) => `<li><span>${escapeHtml(item.name)}</span><b>${item.price ? escapeHtml(item.price) : "未定价"}</b></li>`).join("");
      const dishMore = dishes.length > 4 ? `<li class="package-dish-more">还有 ${dishes.length - 4} 道菜</li>` : "";
      const dishList = dishes.length
        ? `<ul class="package-dish-list">${dishPreview}${dishMore}</ul>`
        : `<p class="package-dish-empty">这个套餐还没有菜品</p>`;
      return `<article class="package-manage-card"><div class="package-card-top"><div><span class="package-label">套餐</span><h3>${escapeHtml(menuPackage.name)}</h3></div><div class="package-card-meta"><span class="package-count">${dishes.length} 道菜</span><span class="package-price ${packagePrice ? "" : "is-empty"}">${packagePrice ? `套餐价 ${escapeHtml(packagePrice)}` : "套餐价未设置"}</span></div></div><p class="package-card-description">${escapeHtml(menuPackage.description || "还没有填写套餐说明")}</p>${dishList}<div class="package-card-actions"><button class="button secondary small" data-action="edit-package" data-package-id="${menuPackage.id}">编辑套餐</button><button class="button secondary small" data-action="go-dishes" data-package-id="${menuPackage.id}">查看菜品库</button>${state.menuPackages.length > 1 ? `<button class="button ghost small danger-text" data-action="delete-package" data-package-id="${menuPackage.id}">删除套餐</button>` : ""}</div></article>`;
    }).join("");
    return `<div class="section-heading"><div><span class="eyebrow">PACKAGE MANAGEMENT</span><h2>套餐管理</h2><p>套餐是可选模板：客人实际看到的菜单 = 套餐 + 加点，或者只选单点。套餐价按整桌计算，菜品单价单独维护。</p></div><div class="section-actions"><button class="button primary" data-action="new-package">＋ 新增套餐</button></div></div><div class="package-manage-grid">${packageCards}</div>${renderPager({ total: totalPackages, page: packagePage, pages: packagePages, countLabel: `共 ${totalPackages} 个套餐`, attribute: "data-package-page" })}`;
  }

  function renderPager({ total, page, pages, countLabel, attribute }) {
    if (total <= 0) return "";
    const numbers = [];
    const firstPage = Math.max(1, Math.min(page - 2, pages - 4));
    const lastPage = Math.min(pages, firstPage + 4);
    for (let index = firstPage; index <= lastPage; index += 1) numbers.push(index);
    const buttons = pages > 1
      ? `<div class="pager-buttons"><button class="button ghost small" ${attribute}="${page - 1}" ${page <= 1 ? "disabled" : ""}>上一页</button>${numbers.map((index) => `<button class="pager-page ${index === page ? "active" : ""}" ${attribute}="${index}">${index}</button>`).join("")}<button class="button ghost small" ${attribute}="${page + 1}" ${page >= pages ? "disabled" : ""}>下一页</button></div>`
      : "";
    return `<div class="history-pager"><span class="history-count">${countLabel}${pages > 1 ? ` · 第 ${page} / ${pages} 页` : ""}</span>${buttons}</div>`;
  }

  function renderDishesView() {
    const dishes = state.dishes;
    const categories = ["全部", ...state.categories];
    if (dishes.some((dish) => !dish.category)) categories.push("未分类");
    const activeFilter = categories.includes(state.menuFilter) ? state.menuFilter : "全部";
    const query = String(state.dishQuery || "").trim().toLowerCase();
    const filtered = dishes.filter((dish) => {
      const categoryOk = activeFilter === "全部" ? true : activeFilter === "未分类" ? !dish.category : dish.category === activeFilter;
      if (!categoryOk) return false;
      if (!query) return true;
      const haystack = `${dish.name} ${dish.description || stripHtml(dish.contentHtml)} ${dish.category}`.toLowerCase();
      return haystack.includes(query);
    });
    const pages = Math.max(1, Math.ceil(filtered.length / DISH_PAGE_SIZE));
    const page = Math.min(Math.max(1, Number(state.dishPage) || 1), pages);
    state.dishPage = page;
    const visible = filtered.slice((page - 1) * DISH_PAGE_SIZE, page * DISH_PAGE_SIZE);

    const rows = visible.length ? visible.map((dish) => {
      const usedBy = packagesUsingDish(dish.id);
      const packageChips = usedBy.length
        ? usedBy.map((menuPackage) => `<span class="dish-package-chip">${escapeHtml(menuPackage.name)}</span>`).join("")
        : `<span class="dish-package-chip is-empty">未加入套餐</span>`;
      return `<div class="menu-row">${dish.image ? `<img class="menu-thumb" src="${escapeHtml(dish.image)}" alt="${escapeHtml(dish.name)}" />` : `<div class="menu-thumb is-empty" aria-hidden="true">无图</div>`}<div class="menu-name"><strong>${escapeHtml(dish.name)}</strong><span>${escapeHtml(dish.description || stripHtml(dish.contentHtml))}</span></div><div class="menu-price ${dish.price ? "" : "is-empty"}">${escapeHtml(dish.price || "未设置单价")}</div><div class="menu-category">${escapeHtml(dish.category || "未分类")}</div><div class="dish-packages">${packageChips}</div><div class="row-actions"><button class="row-action" data-action="edit-dish" data-id="${dish.id}" aria-label="编辑 ${escapeHtml(dish.name)}">✎</button><button class="row-action danger" data-action="delete-dish" data-id="${dish.id}" aria-label="删除 ${escapeHtml(dish.name)}">×</button></div></div>`;
    }).join("") : `<div class="menu-empty">${dishes.length ? "没有匹配的菜品，换个关键词或分类试试。" : "菜品库还是空的，点击右上角添加第一道菜。"}</div>`;

    const countLabel = `共 ${filtered.length} 道菜${query || activeFilter !== "全部" ? `（全部 ${dishes.length} 道）` : ""}`;
    const list = `<div class="menu-list"><div class="menu-list-head"><span>图片</span><span>菜品名称</span><span>菜品单价</span><span>分类</span><span>所属套餐</span><span>操作</span></div>${rows}</div>`;
    const pager = renderPager({ total: filtered.length, page, pages, countLabel, attribute: "data-dish-page" });

    return `<div class="section-heading"><div><span class="eyebrow">DISH LIBRARY</span><h2>菜品管理</h2><p>菜品独立维护，一道菜可以同时用在多个套餐里；改价对所有套餐生效。</p></div><div class="section-actions"><button class="button secondary" data-action="manage-categories">管理分类</button><button class="button primary" data-action="new-menu">＋ 新增菜品</button></div></div>
      <div class="menu-toolbar"><div class="filter-tabs">${categories.map((category) => `<button class="filter-tab ${activeFilter === category ? "active" : ""}" data-menu-filter="${category}">${escapeHtml(category)}</button>`).join("")}</div><input class="dish-search" type="search" data-dish-search value="${escapeHtml(state.dishQuery || "")}" placeholder="搜索菜名、描述、分类" aria-label="搜索菜品" /><span class="field-hint">${state.menuPackages.length} 个套餐</span></div>
      ${list}${pager}`;
  }

  function editorToolbar() {
    return `<div class="editor-tools" role="toolbar" aria-label="富文本工具"><button type="button" data-command="bold"><b>B</b></button><button type="button" data-command="italic"><i>I</i></button><button type="button" data-command="insertUnorderedList">• 列表</button><button type="button" data-command="removeFormat">清除格式</button></div>`;
  }

  function renderCopyStep() {
    return `<div class="section-heading"><div><span class="eyebrow">STEP 02 / INVITATION COPY</span><h2>预设文案</h2><p>先写一套常用文案，之后每次只需要替换客人称呼和预约信息。</p></div><div class="section-actions"><button class="button primary" data-action="next-step">下一步</button></div></div>
      <div class="copy-layout"><div class="copy-card"><div class="copy-field"><label>邀请函标题</label><input type="text" data-bind="copy.title" value="${escapeHtml(state.copy.title)}" /></div><div class="copy-field"><label>访客称呼</label><input type="text" data-bind="copy.greeting" value="${escapeHtml(state.copy.greeting)}" /></div><div class="copy-field"><label>正文内容</label>${editorToolbar()}<div class="editor" contenteditable="true" data-bind="copy.bodyHtml">${sanitizeHtml(state.copy.bodyHtml)}</div></div><div class="copy-field"><label>结尾文案</label><textarea data-bind="copy.closing">${escapeHtml(state.copy.closing)}</textarea></div></div><div class="template-list"><h3>选择邀请函风格</h3>${[
      ["classic", "雅致墨绿", "沉稳、适合正式商务宴请"],
      ["warm", "暖金宴请", "热络、适合节庆与答谢"],
      ["minimal", "极简留白", "克制、适合品牌和私宴"]
    ].map(([key, title, desc]) => `<button class="template-option ${state.template === key ? "active" : ""}" data-template="${key}"><strong>${title}</strong><span>${desc}</span></button>`).join("")}</div></div>`;
  }

  function renderGuestStep() {
    const guest = state.guest;
    const selectedPackage = getGuestMenuPackage();
    const selectedPackageId = selectedPackage ? Number(selectedPackage.id) : 0;
    const packageOptions = [
      `<option value="0" ${selectedPackageId ? "" : "selected"}>不选套餐 · 仅单点 / 无菜单</option>`,
      ...state.menuPackages.map((menuPackage) => {
        const packagePrice = String(menuPackage.price || "").trim();
        return `<option value="${menuPackage.id}" ${Number(menuPackage.id) === selectedPackageId ? "selected" : ""}>${escapeHtml(menuPackage.name)} · ${getPackageDishes(menuPackage).length} 道菜${packagePrice ? ` · ${escapeHtml(packagePrice)}` : ""}</option>`;
      })
    ].join("");
    const menuDishes = getGuestMenuDishes();
    const included = new Set(getPackageDishes(selectedPackage).map((dish) => Number(dish.id)));
    const extraCount = menuDishes.filter((dish) => !included.has(Number(dish.id))).length;
    const dishSummary = menuDishes.length
      ? (selectedPackage ? `${menuDishes.length} 道${extraCount ? ` · 加点 ${extraCount}` : ""}` : `${menuDishes.length} 道单点`)
      : "无菜品";
    return `<div class="section-heading"><div><span class="eyebrow">STEP 03 / GUEST DETAILS</span><h2>客人信息</h2><p>填写本次邀请的具体信息；套餐和菜品都是可选的，生成后仍可以返回修改。</p></div><div class="section-actions"><button class="button primary" data-action="next-step">查看预览</button></div></div>
      <div class="guest-layout"><div class="form-card"><div class="form-grid">${field("guest.name", "客人姓名", { required: true })}${field("guest.partySize", "用餐人数")}${field("guest.date", "预约日期", { type: "date", required: true })}${field("guest.arrivalDate", "到店日期", { type: "date", required: true, hint: "客人实际到店用餐的日期，可以和预约日期不同" })}${field("guest.time", "到店时间", { type: "time", required: true })}${field("guest.table", "包房 / 座位")}${field("guest.note", "备注", { type: "textarea", full: true, placeholder: "例如：请从前台报您的姓名入场" })}<div class="field full"><label>本次邀请套餐</label><select data-bind="guest.packageId">${packageOptions}</select><span class="field-hint">可选。不选套餐也可以只勾选单点菜品；套餐同样可以加点。</span></div></div>${renderExtraDishPicker(selectedPackage)}</div><aside class="guest-side-card"><span class="eyebrow">INVITATION SNAPSHOT</span><h3 data-summary="guest-name">${escapeHtml(guest.name || "待填写客人")}</h3><p>这份信息会同时显示在手机邀请函和发布记录中。</p><div class="guest-side-list"><div><span>套餐</span><strong data-summary="package">${selectedPackage ? escapeHtml(selectedPackage.name) : "无套餐"}</strong></div><div><span>菜品</span><strong data-summary="dishCount">${escapeHtml(dishSummary)}</strong></div><div><span>预约日期</span><strong data-summary="date">${formatDateLong(guest.date)}</strong></div><div><span>到店日期</span><strong data-summary="arrivalDate">${formatDateLong(guest.arrivalDate || guest.date)}</strong></div><div><span>到店时间</span><strong data-summary="time">${escapeHtml(guest.time || "待填写")}</strong></div><div><span>人数</span><strong data-summary="partySize">${escapeHtml(guest.partySize || "待填写")}</strong></div><div><span>座位</span><strong data-summary="table">${escapeHtml(guest.table || "待安排")}</strong></div></div></aside></div>`;
  }

  function extraDishSelection() {
    const menuPackage = getGuestMenuPackage();
    const included = new Set(getPackageDishes(menuPackage).map((dish) => Number(dish.id)));
    const dishes = getGuestMenuDishes();
    return {
      included,
      dishes,
      extras: dishes.filter((dish) => !included.has(Number(dish.id))).length
    };
  }

  function renderExtraDishPicker(menuPackage) {
    const included = new Set(getPackageDishes(menuPackage).map((dish) => Number(dish.id)));
    const selected = new Set((state.guest.dishIds || []).map(Number));
    const categories = [];
    state.dishes.forEach((dish) => {
      const category = dish.category || "未分类";
      if (!categories.includes(category)) categories.push(category);
    });
    const groups = categories.map((category) => {
      const dishes = state.dishes.filter((dish) => (dish.category || "未分类") === category);
      const rows = dishes.map((dish) => {
        const isIncluded = included.has(Number(dish.id));
        const checked = isIncluded || selected.has(Number(dish.id));
        return `<label class="extra-dish-row ${isIncluded ? "is-included" : ""}"><input type="checkbox" data-extra-dish="${dish.id}" ${checked ? "checked" : ""} ${isIncluded ? "disabled" : ""} /><span class="extra-dish-name">${escapeHtml(dish.name)}</span><span class="extra-dish-price">${isIncluded ? "套餐内" : escapeHtml(dish.price || "")}</span></label>`;
      }).join("");
      return `<div class="extra-dish-group"><span class="extra-dish-category">${escapeHtml(category)}</span>${rows}</div>`;
    }).join("");
    const { dishes, extras } = extraDishSelection();
    const summary = dishes.length
      ? (menuPackage ? `已选 ${dishes.length} 道菜${extras ? `，其中加点 ${extras} 道` : ""}` : `已选 ${dishes.length} 道单点菜品`)
      : "未选菜品，将生成不带菜单的邀请函";
    return `<div class="extra-dish-panel">
      <div class="extra-dish-head"><div><strong>加点 / 单点菜品</strong><span class="field-hint">套餐内菜品自动包含；不选套餐时只显示勾选项。都不选也可以直接发布。</span></div><button class="button ghost small" data-action="clear-extra-dishes" ${extras ? "" : "disabled"}>清空加点</button></div>
      ${state.dishes.length ? `<div class="extra-dish-list">${groups}</div>` : `<div class="menu-empty">菜品库还是空的，先在「菜品管理」里添加菜品。</div>`}
      <p class="extra-dish-summary">${escapeHtml(summary)}</p>
    </div>`;
  }

  function updateExtraDishSummary() {
    const summary = $(".extra-dish-summary");
    if (!summary) return;
    const { dishes, extras } = extraDishSelection();
    const menuPackage = getGuestMenuPackage();
    summary.textContent = dishes.length
      ? (menuPackage ? `已选 ${dishes.length} 道菜${extras ? `，其中加点 ${extras} 道` : ""}` : `已选 ${dishes.length} 道单点菜品`)
      : "未选菜品，将生成不带菜单的邀请函";
    const clearButton = $('[data-action="clear-extra-dishes"]');
    if (clearButton) clearButton.disabled = extras === 0;
  }

  function renderPublishStep() {
    const path = cachedPublishPath();
    const expiry = addMonths(new Date().toISOString().slice(0, 10), Number(state.settings.expiryMonths) || 6);
    const configuredDomain = String(state.settings.domain || "").trim();
    const publicBaseUrl = configuredDomain && !configuredDomain.includes("invite.example.com") ? configuredDomain : state.settings.cosPublicBaseUrl;
    const cosReady = Boolean(state.cosStatus?.configured);
    const statusText = state.cosStatus ? (cosReady ? "COS 凭证已配置，可以真实上传" : "COS 凭证尚未配置，请先在工作台设置中完成配置") : "发布时会通过本地服务连接腾讯云 COS";
    // No fake "all checks passed" banner: only surface the blocking case.
    const warningBlock = cosReady
      ? ""
      : `<div class="publish-status is-warning"><span class="status-dot"></span><div><strong>还差一步：COS 凭证未配置</strong><span>先在「工作台设置」里填写 SecretId 与 SecretKey，否则无法上传。</span></div></div>`;
    return `<div class="section-heading"><div><span class="eyebrow">STEP 04 / REVIEW & PUBLISH</span><h2>预览并发布</h2><p>确认邀请函与所选菜单后生成独立 HTML，发布到配置的腾讯云 COS 路径。</p></div><div class="section-actions"><button class="button secondary" data-action="share-card">分享卡片</button><button class="button secondary" data-action="open-preview">放大预览</button></div></div>
      <div class="publish-card">${warningBlock}<div class="oss-box"><label>固定发布路径</label><div class="oss-path"><strong>${escapeHtml(publicBaseUrl)}</strong>/<span data-publish-path>${escapeHtml(path || "正在生成文件名…")}</span></div><label style="margin-top:12px">COS 上传状态</label><div class="oss-path">${escapeHtml(statusText)}</div><label style="margin-top:12px">自动过期</label><div class="oss-path">发布后 ${Number(state.settings.expiryMonths) || 6} 个月 · ${expiry}</div></div><div class="publish-actions"><button class="button secondary" data-action="prev-step">返回修改</button>${cosReady ? "" : `<button class="button secondary" data-action="go-settings">去配置 COS</button>`}<button class="button gold" data-action="publish" ${state.publishing || !cosReady ? "disabled" : ""}>${state.publishing ? "正在生成并上传…" : "生成并上传"}</button></div></div>`;
  }

  function renderOverviewView() {
    const latest = state.latestRecord;
    const totalMenuItems = state.dishes.length;
    return `<div class="section-heading"><div><span class="eyebrow">WORKSPACE OVERVIEW</span><h2>概览</h2><p>从这里快速进入日常邀请函制作和素材维护。</p></div><div class="section-actions"><button class="button primary" data-action="go-invite">创建邀请函</button></div></div><div class="overview-grid"><div class="form-card"><span class="eyebrow">当前店铺</span><h3 class="overview-number">${escapeHtml(state.restaurant.name)}</h3><p class="field-hint">${escapeHtml(state.restaurant.branch)} · ${state.menuPackages.length} 个套餐 · ${totalMenuItems} 道菜</p></div><div class="form-card"><span class="eyebrow">发布记录</span><h3 class="overview-number">${state.recordCount}</h3><p class="field-hint">已生成的邀请函数量</p></div><div class="form-card"><span class="eyebrow">本地数据</span><h3 class="overview-number">${formatBytes(state.dataSize)}</h3><p class="field-hint">SQLite 数据库与上传图片</p></div></div><div class="form-card" style="margin-top:14px"><h3 class="card-title">最近发布</h3>${latest ? `<div class="history-line"><div><strong>${escapeHtml(latest.guest)}</strong><span>${escapeHtml(latest.generatedAt)}</span></div><a href="${escapeHtml(latest.url)}" target="_blank" rel="noreferrer">${escapeHtml(latest.url)}</a></div>` : `<div class="menu-empty">还没有发布记录，完成第一份邀请函后会显示在这里。</div>`}</div>`;
  }

  function renderAssetsView() {
    const assets = [
      [state.restaurant.logo, "店铺 Logo"],
      [state.restaurant.heroImage, "主视觉"],
      [state.restaurant.backgroundImage, "邀请函背景"],
      ...state.restaurant.environmentImages.map((src, index) => [src, `环境图 ${index + 1}`]),
      ...state.dishes.map((dish) => [dish.image, `菜品 · ${dish.name}`])
    ].filter(([src]) => src);
    return `<div class="section-heading"><div><span class="eyebrow">LOCAL ASSET LIBRARY</span><h2>素材库</h2><p>上传过的图片会保存在浏览器本地，生成邀请函时可以随时复用。</p></div><div class="section-actions"><button class="button primary" data-action="go-invite">去配置素材</button></div></div><div class="asset-grid">${assets.map(([src, label]) => `<div class="asset-tile"><img src="${escapeHtml(src)}" alt="${escapeHtml(label)}" /><div><strong>${escapeHtml(label)}</strong><span>可用于邀请函</span></div></div>`).join("")}</div>`;
  }

  function renderHistoryView() {
    const { items, total, page, pages, loading } = state.records;

    const rows = items.map((record) => {
      const booked = record.date ? `预约 ${record.date}` : "";
      const arrival = [record.arrivalDate || record.date, record.time].filter(Boolean).join(" ");
      const when = arrival ? `到店 ${arrival}` : "";
      const meta = [booked, when, record.partySize].filter(Boolean).join(" · ") || "未记录预约信息";
      const dishCount = Number(record.dishCount) || 0;
      const price = record.packagePrice ? `套餐价 ${record.packagePrice}` : (dishCount ? "单点" : "无菜单");
      const fileName = record.hash ? `${record.hash}.html` : "旧记录";
      const dishSummary = (record.dishes || []).map((dish) => `${dish.name}${dish.price ? ` ${dish.price}` : ""}`).join("、");
      return `<div class="history-row"><div class="history-cell"><strong>${escapeHtml(record.guest || "未命名客人")}</strong><span>${escapeHtml(meta)}</span></div><div class="history-cell" title="${escapeHtml(dishSummary || "未记录菜品")}"><strong>${escapeHtml(record.packageName || (dishCount ? "单点菜品" : "无菜单"))}</strong><span>${escapeHtml(price)}${dishCount ? ` · ${dishCount} 道菜` : ""}</span></div><span>${escapeHtml(record.generatedAt || "—")}</span><span>${escapeHtml(record.expiresAt || "—")}</span><div class="history-cell history-file"><code title="${escapeHtml(record.key || fileName)}">${escapeHtml(fileName)}</code><a href="${escapeHtml(record.url)}" target="_blank" rel="noreferrer">打开 ↗</a></div><div class="history-cell history-actions"><button class="row-action danger" data-delete-record="${record.id}" aria-label="删除记录">×</button></div></div>`;
    }).join("");

    let pager = "";
    if (total > state.records.pageSize) {
      const pageNumbers = [];
      const firstPage = Math.max(1, Math.min(page - 2, pages - 4));
      const lastPage = Math.min(pages, firstPage + 4);
      for (let index = firstPage; index <= lastPage; index += 1) pageNumbers.push(index);
      pager = `<div class="history-pager"><span class="history-count">共 ${total} 条 · 第 ${page} / ${pages} 页</span><div class="pager-buttons"><button class="button ghost small" data-history-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>上一页</button>${pageNumbers.map((index) => `<button class="pager-page ${index === page ? "active" : ""}" data-history-page="${index}">${index}</button>`).join("")}<button class="button ghost small" data-history-page="${page + 1}" ${page >= pages ? "disabled" : ""}>下一页</button></div></div>`;
    } else if (total) {
      pager = `<div class="history-pager"><span class="history-count">共 ${total} 条</span></div>`;
    }

    const body = loading && !items.length
      ? `<div class="menu-empty">正在从数据库载入发布记录…</div>`
      : items.length
        ? `<div class="history-table"><div class="history-head"><span>客人</span><span>套餐 / 套餐价</span><span>发布时间</span><span>过期时间</span><span>文件 / 链接</span><span>操作</span></div>${rows}</div>${pager}`
        : `<div class="menu-empty">还没有发布记录，完成第一份邀请函后会出现在这里。</div>`;

    return `<div class="section-heading"><div><span class="eyebrow">PUBLISH HISTORY</span><h2>发布记录</h2><p>邀请函用哈希文件名发布，记录存在本地 SQLite 里，可按页翻看。</p></div><div class="section-actions"><button class="button primary" data-action="go-invite">新建邀请函</button></div></div>${body}`;
  }

  function renderSettingsView() {
    const status = state.cosStatus;
    const missing = missingCosCredentialNames(status);
    const statusMessage = status
      ? status.configured
        ? `凭证已配置，目标存储桶为 ${status.bucket}。`
        : missing.length
          ? `还缺少 ${missing.join(" 和 ")}。COS 连接需要 SecretId 和 SecretKey 两项密钥。`
          : status.message || "尚未配置 COS 凭证。"
      : "点击测试连接，验证 COS 配置。";
    const secretIdConfigured = status && !status.missing?.includes("TENCENT_SECRET_ID");
    const secretKeyConfigured = status && !status.missing?.includes("TENCENT_SECRET_KEY");
    return `<div class="section-heading"><div><span class="eyebrow">WORKSPACE SETTINGS</span><h2>工作台设置</h2><p>品牌、店铺和发布配置都集中在这里；换一家店只需要改这一页。</p></div><div class="section-actions"><button class="button secondary" data-action="test-oss">测试 COS 连接</button><button class="button primary" data-action="save-settings">保存设置</button></div></div><div class="form-card"><h3 class="card-title">品牌与工作区</h3><p class="field-hint">这些内容会出现在侧栏、浏览器标题、邀请函和分享卡片里。</p><div class="form-grid">${field("restaurant.name", "餐厅名称", { required: true, hint: "侧栏、邀请函和分享卡片的主标题" })}${field("restaurant.branch", "分店 / 门店", { hint: "显示在餐厅名称下方" })}${field("settings.appName", "系统名称", { hint: "侧栏品牌名与浏览器标题" })}${field("settings.appTagline", "品牌副标", { hint: "侧栏品牌名下方，例如 LOCAL PUBLISHER" })}${field("settings.appMark", "品牌标记", { hint: "侧栏左上角方块里的单字，例如 食 / 茶 / 酒" })}${field("settings.workspaceLabel", "工作区标签", { hint: "接在分店后面，例如 本地项目；留空只显示分店" })}${field("settings.operatorName", "操作员姓名", { hint: "侧栏左下角显示；留空显示「管理员」" })}${field("settings.operatorRole", "操作员角色")}</div></div><div class="form-card"><h3 class="card-title">发布配置</h3><div class="form-grid">${field("settings.domain", "访问域名", { required: true, hint: "邀请函对外展示的域名，可填自定义域名或 COS 默认域名" })}${field("settings.ossPrefix", "COS 固定目录", { required: true, hint: "例如 invitations" })}${field("settings.expiryMonths", "过期月数", { type: "number", hint: "会同步配置 COS 生命周期" })}${field("settings.cosBucket", "COS 存储桶", { required: true, hint: "例如 your-bucket-1250000000" })}${field("settings.cosRegion", "COS 地域", { required: true, hint: "例如 ap-shanghai" })}${field("settings.cosPublicBaseUrl", "COS 访问域名", { required: true, hint: "存储桶访问域名或自定义 CDN 域名" })}</div></div><div class="form-card"><h3 class="card-title">COS 访问密钥</h3><p class="field-hint">COS 连接需要 SecretId 和 SecretKey 两项密钥，首次配置请同时填写。填写后可点保存设置，也可以直接测试 COS 连接。</p><div class="form-grid"><div class="field"><label for="cos-secret-id">SecretId</label><input id="cos-secret-id" type="password" autocomplete="new-password" placeholder="${secretIdConfigured ? "已配置，留空则保持不变" : "输入腾讯云 SecretId"}" data-credential="secretId" /></div><div class="field"><label for="cos-secret-key">SecretKey</label><input id="cos-secret-key" type="password" autocomplete="new-password" placeholder="${secretKeyConfigured ? "已配置，留空则保持不变" : "输入腾讯云 SecretKey"}" data-credential="secretKey" /></div></div></div><div class="form-card"><h3 class="card-title">COS 连接状态</h3><p id="cos-status" class="field-hint" style="font-size:12px;line-height:1.8">${escapeHtml(statusMessage)}</p></div>`;
  }

  function renderGuestStepKeepingScroll() {
    const grid = $(".content-grid");
    const scrollTop = grid ? grid.scrollTop : 0;
    renderStep();
    if (grid) grid.scrollTop = scrollTop;
  }

  function renderStep() {
    const content = $("#step-content");
    const stepper = $(".stepper");
    const preview = $(".preview-panel");
    const contentGrid = $(".content-grid");
    if (!content) return;
    if (state.currentView !== "invite") {
      stepper.style.display = "none";
      // "" restores the stylesheet display so the panel keeps its flex layout.
      preview.style.display = state.currentView === "overview" ? "" : "none";
      contentGrid.classList.toggle("is-full-width", state.currentView !== "overview");
      const viewRenderers = {
        overview: renderOverviewView,
        packages: renderPackagesView,
        dishes: renderDishesView,
        assets: renderAssetsView,
        history: renderHistoryView,
        settings: renderSettingsView
      };
      content.innerHTML = (viewRenderers[state.currentView] || renderSettingsView)();
      updateNav();
      return;
    }
    stepper.style.display = "grid";
    preview.style.display = "";
    contentGrid.classList.remove("is-full-width");
    const renderers = [renderStoreStep, renderCopyStep, renderGuestStep, renderPublishStep];
    content.innerHTML = renderers[state.currentStep]();
    if (state.currentStep === 3) {
      resolvePublishPath().then(({ path: resolvedPath }) => {
        const node = $("[data-publish-path]");
        if (node) node.textContent = resolvedPath;
      }).catch(() => {});
    }
    $$(".step-item").forEach((item) => {
      const active = Number(item.dataset.step) === state.currentStep;
      item.classList.toggle("active", active);
      item.setAttribute("aria-selected", String(active));
    });
    updateNav();
    updateGuestSummary();
  }

  function updateNav() {
    $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === state.currentView));
    const current = {
      invite: "邀请函生成",
      overview: "概览",
      packages: "套餐管理",
      dishes: "菜品管理",
      assets: "素材库",
      history: "发布记录",
      settings: "工作台设置"
    }[state.currentView] || "邀请函生成";
    const breadcrumb = $(".breadcrumb strong");
    const heading = $(".topbar h1");
    const main = $(".main-content");
    if (breadcrumb) breadcrumb.textContent = current;
    if (heading) heading.textContent = state.currentView === "invite" ? "创建一份新的邀请函" : current;
    // Management views already carry a section heading; hide the page-level
    // eyebrow/title there so the same title is not printed twice.
    if (main) main.classList.toggle("is-manage", state.currentView !== "invite");
  }

  function updateGuestSummary() {
    const menuPackage = getGuestMenuPackage();
    const { dishes, extras } = extraDishSelection();
    const dishLabel = dishes.length
      ? (menuPackage ? `${dishes.length} 道${extras ? ` · 加点 ${extras}` : ""}` : `${dishes.length} 道单点`)
      : "无菜品";
    const mappings = { "guest-name": state.guest.name || "待填写客人", package: menuPackage ? menuPackage.name : "无套餐", dishCount: dishLabel, date: formatDateLong(state.guest.date), arrivalDate: formatDateLong(state.guest.arrivalDate || state.guest.date), time: state.guest.time || "待填写", partySize: state.guest.partySize || "待填写", table: state.guest.table || "待安排" };
    Object.entries(mappings).forEach(([key, value]) => {
      const node = $(`[data-summary="${key}"]`);
      if (node) node.textContent = value;
    });
  }

  function renderPhonePreview(target = "#phone-preview") {
    const node = typeof target === "string" ? $(target) : target;
    if (!node) return;
    const { restaurant, guest, copy } = state;
    const selectedPackage = getGuestMenuPackage();
    const menu = getGuestMenuDishes();
    const includedIds = new Set(getPackageDishes(selectedPackage).map((dish) => Number(dish.id)));
    const includedCount = includedIds.size;
    const extraCount = menu.filter((dish) => !includedIds.has(Number(dish.id))).length;
    const packagePrice = String(selectedPackage?.price || "").trim();
    const packagePriceMarkup = packagePrice
      ? `<span class="invite-package-price">套餐价 ${escapeHtml(packagePrice)}${includedCount ? ` · 套餐内 ${includedCount} 道` : ""}${extraCount ? ` · 加点 ${extraCount} 道` : ""}</span>`
      : "";
    const logo = restaurant.logo ? `<img class="invite-logo" src="${escapeHtml(restaurant.logo)}" alt="店铺 Logo" />` : "";
    const mapUrl = getMapUrl(restaurant);
    const environmentGallery = restaurant.environmentImages.map((src, index) => `<img src="${escapeHtml(src)}" alt="酒店环境图片 ${index + 1}" />`).join("");
    const contactName = restaurant.contactName || "酒店联系人";
    const contactPhone = restaurant.contactPhone || restaurant.phone;
    const backgroundStyle = `background-color:${safeColor(restaurant.backgroundColor)};${restaurant.backgroundImage ? `background-image:url('${escapeHtml(restaurant.backgroundImage)}');background-size:cover;background-position:center;` : ""}`;
    const generalPhone = restaurant.phone && restaurant.phone !== contactPhone
      ? `<div class="invite-contact"><span>酒店总机</span><a href="tel:${escapeHtml(restaurant.phone)}">${escapeHtml(restaurant.phone)}</a></div>`
      : "";
    node.innerHTML = `<div class="invite-preview template-${state.template}" style="${backgroundStyle}"><section class="invite-hero">${restaurant.heroImage ? `<img class="invite-hero-image" src="${escapeHtml(restaurant.heroImage)}" alt="" />` : ""}${logo}<span class="invite-hero-kicker">SPECIAL INVITATION · ${escapeHtml(guest.arrivalDate || guest.date || "DATE")}</span><h3>${escapeHtml(restaurant.name || "酒店 / 场地名称")}</h3><p>${escapeHtml(restaurant.branch || "分店 / 场地")} · ${escapeHtml(copy.title || "诚邀您莅临")}</p></section><section class="invite-section"><h4 class="invite-greeting">${escapeHtml(copy.greeting || `尊敬的「${guest.name || "贵宾"}」您好！`)}</h4><div class="invite-copy">${sanitizeHtml(copy.bodyHtml || "<p>诚邀您莅临，期待与您相聚。</p>")}</div><div class="invite-details"><div class="invite-detail"><span>预约日期</span><strong>${escapeHtml(formatDateLong(guest.date))}</strong></div><div class="invite-detail"><span>到店日期</span><strong>${escapeHtml(formatDateLong(guest.arrivalDate || guest.date))}</strong></div><div class="invite-detail"><span>到店时间</span><strong>${escapeHtml(guest.time || "待填写")}</strong></div><div class="invite-detail"><span>用餐人数</span><strong>${escapeHtml(guest.partySize || "待填写")}</strong></div><div class="invite-detail"><span>包房 / 座位</span><strong>${escapeHtml(guest.table || "待安排")}</strong></div>${guest.note ? `<div class="invite-divider"></div><div class="invite-detail"><span>备注</span><strong>${escapeHtml(guest.note)}</strong></div>` : ""}</div></section>${environmentGallery ? `<section class="invite-section invite-environment"><h4 class="invite-menu-title">酒店环境</h4><div class="invite-environment-gallery">${environmentGallery}</div></section>` : ""}${menu.length ? `<section class="invite-section"><h4 class="invite-menu-title">${escapeHtml(selectedPackage ? selectedPackage.name + " · 为您准备的菜单" : "为您准备的菜单")}${packagePriceMarkup}</h4>${menu.map((item) => { const itemPrice = String(item.price || "").trim(); const inPackage = includedIds.has(Number(item.id)); const itemPriceLabel = itemPrice ? `${inPackage ? "" : selectedPackage ? "加点 " : "单点 "}${itemPrice}` : ""; const itemImage = item.image ? `<img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}" />` : ""; return `<div class="invite-menu-item">${itemImage}<div><strong>${escapeHtml(item.name)}${itemPriceLabel ? ` <span class="invite-menu-price">${escapeHtml(itemPriceLabel)}</span>` : ""}</strong><p>${escapeHtml(item.description || stripHtml(item.contentHtml))}</p></div></div>`; }).join("")}</section>` : ""}<section class="invite-location"><h4>到店地址</h4><p>${escapeHtml(restaurant.address || "地址待填写")}<br />${escapeHtml(restaurant.metro || "交通说明待填写")}</p><a class="invite-map-link" href="${escapeHtml(mapUrl)}" target="_blank" rel="noopener noreferrer">在高德地图中查看 ↗</a><div class="invite-contact"><span>${escapeHtml(restaurant.contactTitle || "联系人")} · ${escapeHtml(contactName)}</span><a href="tel:${escapeHtml(contactPhone || "")}">${escapeHtml(contactPhone || "电话待填写")}</a></div>${generalPhone}</section><div class="invite-footer">${escapeHtml(copy.closing || "期待与您相聚")}<br />${escapeHtml(restaurant.name || "邀请函")}</div></div>`;
  }

  function getMapUrl(restaurant) {
    const customUrl = String(restaurant.mapUrl || "").trim();
    if (customUrl) {
      try {
        const parsed = new URL(customUrl);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
      } catch (error) {
        // Fall back to a search link when the custom URL is incomplete.
      }
    }
    const keyword = restaurant.address || restaurant.name || "酒店地址";
    return `https://uri.amap.com/search?keyword=${encodeURIComponent(keyword)}&callnative=1`;
  }

  function safeColor(value) {
    return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? value : "#f5f0e8";
  }

  function stripHtml(value) {
    const node = document.createElement("div");
    node.innerHTML = value || "";
    return node.textContent || "";
  }

  function invitationIdentity() {
    const menuPackage = getGuestMenuPackage();
    const parts = [
      state.guest.name || "",
      state.guest.date || "",
      state.guest.arrivalDate || state.guest.date || "",
      state.guest.time || "",
      state.guest.partySize || "",
      state.guest.table || "",
      menuPackage ? menuPackage.id : 0
    ];
    // Only append dish ids when some are selected, so invitations published
    // before a-la-carte support keep their existing hash and link.
    const extraIds = [...new Set((state.guest.dishIds || []).map(Number))]
      .filter((id) => id && getDish(id))
      .sort((a, b) => a - b);
    if (extraIds.length) parts.push(extraIds.join(","));
    return parts.join("|");
  }

  function fallbackHash(value) {
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    for (const byte of new TextEncoder().encode(value)) {
      hash = ((hash ^ BigInt(byte)) * prime) & 0xffffffffffffffffn;
    }
    return hash.toString(16).padStart(16, "0");
  }

  async function invitationHash() {
    const identity = invitationIdentity();
    if (PUBLISH_HASH_CACHE.identity === identity && PUBLISH_HASH_CACHE.hash) return PUBLISH_HASH_CACHE.hash;
    let hash = fallbackHash(identity);
    try {
      if (globalThis.crypto?.subtle) {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
        hash = Array.from(new Uint8Array(digest).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
    } catch (error) {
      // Keep the stable fallback when Web Crypto is unavailable.
    }
    PUBLISH_HASH_CACHE.identity = identity;
    PUBLISH_HASH_CACHE.hash = hash;
    return hash;
  }

  function publishPathFor(hash) {
    const arrivalDate = state.guest.arrivalDate || state.guest.date;
    const year = arrivalDate ? new Date(`${arrivalDate}T00:00:00`).getFullYear() : new Date().getFullYear();
    return `${state.settings.ossPrefix || "invitations"}/${year}/${hash}.html`;
  }

  async function resolvePublishPath() {
    const hash = await invitationHash();
    return { hash, path: publishPathFor(hash) };
  }

  function cachedPublishPath() {
    return PUBLISH_HASH_CACHE.identity === invitationIdentity() && PUBLISH_HASH_CACHE.hash
      ? publishPathFor(PUBLISH_HASH_CACHE.hash)
      : "";
  }

  // The published HTML is opened from COS, so relative asset paths would 404.
  // Inline every same-origin image so the invitation is self-contained.
  async function inlineLocalImages(html, onProgress) {
    const sources = new Set();
    html.replace(/<img[^>]+src="([^"]+)"/g, (match, src) => {
      sources.add(src);
      return match;
    });
    html.replace(/url\('([^']+)'\)/g, (match, src) => {
      sources.add(src);
      return match;
    });
    const local = [...sources].filter((src) => src && !/^(data:|https?:|blob:)/i.test(src));
    if (!local.length) {
      onProgress?.({ done: 0, total: 0 });
      return html;
    }
    const replacements = new Map();
    const failed = [];
    let done = 0;
    const total = local.length;
    onProgress?.({ done, total });
    await Promise.all(local.map(async (src) => {
      try {
        const response = await fetch(src);
        if (!response.ok) {
          failed.push(src);
          return;
        }
        const dataUrl = await readFile(await response.blob());
        // Existing uploads may predate upload-time compression; shrink them
        // while inlining so the published payload stays reasonable.
        const optimized = await compressImageDataUrl(dataUrl, { maxEdge: 1600 });
        replacements.set(src, optimized.dataUrl);
      } catch (error) {
        failed.push(src);
      } finally {
        done += 1;
        onProgress?.({ done, total });
      }
    }));
    // A published page that still points at 127.0.0.1 is worse than a clear
    // failure: the guest would see a broken image with no way to recover.
    if (failed.length) {
      console.error("images could not be inlined", failed);
      throw new Error(`有 ${failed.length} 张图片无法读取，请重新上传后再发布`);
    }
    let output = html;
    replacements.forEach((dataUrl, src) => {
      output = output.split(`src="${src}"`).join(`src="${dataUrl}"`);
      output = output.split(`url('${src}')`).join(`url('${dataUrl}')`);
    });
    return output;
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("图片加载失败"));
      image.src = src;
    });
  }

  function roundRect(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
  }

  function fitText(ctx, text, maxWidth) {
    const value = String(text || "");
    if (ctx.measureText(value).width <= maxWidth) return value;
    let output = value;
    while (output.length > 1 && ctx.measureText(`${output}…`).width > maxWidth) output = output.slice(0, -1);
    return `${output}…`;
  }

  // 1200x630 share card: background photo, invitation details and a QR code
  // pointing at the published URL. The server uploads it as the og:image.
  async function generateShareCard(url) {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 630;
    const ctx = canvas.getContext("2d");
    const base = ctx.createLinearGradient(0, 0, 1200, 630);
    base.addColorStop(0, "#15243b");
    base.addColorStop(1, "#2c4a44");
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 1200, 630);

    const background = state.restaurant.shareBackground || state.restaurant.heroImage;
    if (background) {
      try {
        const image = await loadImage(background);
        const scale = Math.max(1200 / image.width, 630 / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        ctx.drawImage(image, (1200 - width) / 2, (630 - height) / 2, width, height);
      } catch (error) {
        // Keep the gradient when the image cannot be loaded.
      }
    }

    const gradient = ctx.createLinearGradient(0, 0, 1200, 0);
    gradient.addColorStop(0, "rgba(13,22,33,.9)");
    gradient.addColorStop(0.58, "rgba(13,22,33,.62)");
    gradient.addColorStop(1, "rgba(13,22,33,.3)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 1200, 630);

    ctx.textAlign = "left";
    ctx.fillStyle = "#e4bb7b";
    ctx.font = "600 20px 'PingFang SC', 'Helvetica Neue', sans-serif";
    ctx.fillText("SPECIAL INVITATION", 72, 128);

    ctx.fillStyle = "#fffdf9";
    ctx.font = "600 56px 'Songti SC', 'PingFang SC', Georgia, serif";
    ctx.fillText(fitText(ctx, state.restaurant.name || "邀请函", 700), 72, 205);

    ctx.fillStyle = "rgba(255,253,249,.88)";
    ctx.font = "500 25px 'PingFang SC', 'Helvetica Neue', sans-serif";
    ctx.fillText(fitText(ctx, state.copy.title || "诚邀您莅临", 700), 74, 252);

    ctx.fillStyle = "rgba(228,187,123,.75)";
    ctx.fillRect(74, 288, 76, 3);

    const arrivalDate = state.guest.arrivalDate || state.guest.date;
    const arrivalText = [formatDateLong(arrivalDate), state.guest.time].filter(Boolean).join("  ");
    ctx.fillStyle = "#fffdf9";
    ctx.font = "600 40px 'PingFang SC', 'Helvetica Neue', sans-serif";
    ctx.fillText(fitText(ctx, arrivalText || "时间待定", 700), 72, 366);

    ctx.fillStyle = "rgba(255,253,249,.72)";
    ctx.font = "400 21px 'PingFang SC', 'Helvetica Neue', sans-serif";
    const meta = [state.restaurant.branch, state.guest.partySize, state.guest.table].filter(Boolean).join(" · ");
    ctx.fillText(fitText(ctx, meta, 700), 74, 410);
    ctx.fillText(fitText(ctx, state.restaurant.address || "", 700), 74, 446);

    const panel = { x: 844, y: 150, width: 292, height: 348 };
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.32)";
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 12;
    roundRect(ctx, panel.x, panel.y, panel.width, panel.height, 22);
    ctx.fillStyle = "#fffdf9";
    ctx.fill();
    ctx.restore();

    const qrSize = 244;
    const qr = await loadImage(`/api/qrcode.png?size=480&data=${encodeURIComponent(url)}`);
    ctx.drawImage(qr, panel.x + (panel.width - qrSize) / 2, panel.y + 26, qrSize, qrSize);

    ctx.textAlign = "center";
    ctx.fillStyle = "#15243b";
    ctx.font = "600 18px 'PingFang SC', 'Helvetica Neue', sans-serif";
    ctx.fillText("扫码查看邀请函", panel.x + panel.width / 2, panel.y + panel.height - 52);
    ctx.fillStyle = "#8a939f";
    ctx.font = "400 14px 'PingFang SC', 'Helvetica Neue', sans-serif";
    ctx.fillText("长按识别 · 转发给宾客", panel.x + panel.width / 2, panel.y + panel.height - 26);
    ctx.textAlign = "left";

    return canvas.toDataURL("image/jpeg", 0.92);
  }

  async function openShareCard() {
    const configuredDomain = String(state.settings.domain || "").trim();
    const publicBase = configuredDomain && !configuredDomain.includes("invite.example.com") ? configuredDomain : state.settings.cosPublicBaseUrl;
    const { path } = await resolvePublishPath();
    const url = `${String(publicBase).replace(/\/$/, "")}/${path}`;
    state.modal = { type: "share-card", loading: true, url };
    renderModal();
    try {
      const card = await generateShareCard(url);
      state.modal = { type: "share-card", loading: false, url, card };
    } catch (error) {
      state.modal = { type: "share-card", loading: false, url, error: error.message };
    }
    renderModal();
  }

  async function buildInvitationHtml(onProgress) {
    const cloneNode = document.createElement("div");
    renderPhonePreview(cloneNode);
    const body = await inlineLocalImages(cloneNode.innerHTML, onProgress);
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(state.copy.title || state.restaurant.name)}</title><style>
      body{margin:0;background:#f5f0e8;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#1f2529}
      .invite-preview{max-width:520px;margin:0 auto;min-height:100vh;background:#f5f0e8}
      .invite-hero{position:relative;min-height:320px;padding:28px 24px;display:flex;flex-direction:column;justify-content:flex-end;background:#243d3a;color:#fffaf0;overflow:hidden}
      .invite-hero::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(13,28,26,.05),rgba(13,28,26,.76));pointer-events:none}
      .invite-hero-image{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.38}
      .invite-hero>*:not(.invite-hero-image){position:relative;z-index:1}
      .invite-hero h3{margin:8px 0;font:500 36px Georgia,serif}
      .invite-hero p,.invite-hero-kicker{font-size:13px}
      .invite-section{padding:24px}
      .invite-greeting,.invite-menu-title{font:500 23px Georgia,serif}
      .invite-package-price{display:block;margin-top:5px;color:#9d6e2b;font:600 14px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
      .invite-copy{color:#60665f;line-height:1.8}
      .invite-details{display:grid;gap:10px;margin-top:18px;padding:15px;border:1px solid #dfd6c6}
      .invite-detail{display:flex;justify-content:space-between;font-size:13px}
      .invite-detail span{color:#7c817b}
      .invite-menu-item{display:grid;gap:12px;padding:16px 0;border-top:1px solid #e2d9c9}
      .invite-menu-item img{width:100%;height:auto;display:block;border-radius:3px;object-fit:contain}
      .invite-menu-item strong{font-size:14px}
      .invite-menu-item p{color:#7b8078;font-size:12px}
      .invite-menu-price{margin-left:5px;color:#9d6e2b;font-size:12px;font-weight:700}
      .invite-environment-gallery{display:grid;grid-template-columns:1fr;gap:8px}
      .invite-environment-gallery img{width:100%;height:auto;object-fit:contain}
      .invite-location{padding:18px 24px;background:#253f3b;color:#f7f0e4}
      .invite-location p{line-height:1.7;font-size:12px}
      .invite-map-link,.invite-contact a{color:inherit}
      .invite-map-link{display:inline-flex;min-height:44px;align-items:center;font-size:13px;font-weight:700}
      .invite-contact{min-height:44px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,.2);font-size:12px}
      .invite-contact a{min-height:44px;display:inline-flex;align-items:center}
      .invite-location a:focus-visible{outline:2px solid currentColor;outline-offset:2px}
      .invite-footer{padding:20px 24px 30px;color:#97998f;text-align:center;font-size:11px}
      .template-warm .invite-hero{background:#634326}
      .template-warm .invite-location{background:#62462b}
      .template-warm .invite-hero-kicker,.template-warm .invite-menu-price{color:#c99346}
      .template-minimal{background:#fbfaf8}
      .template-minimal .invite-hero{min-height:190px;background:#d8d0c1;color:#28312e}
      .template-minimal .invite-hero::after{background:linear-gradient(180deg,rgba(255,255,255,.02),rgba(241,236,226,.86))}
      .template-minimal .invite-hero-image{opacity:.2;mix-blend-mode:multiply}
      .template-minimal .invite-hero p,.template-minimal .invite-copy{color:#61645e}
      .template-minimal .invite-hero-kicker{color:#7c694d}
      .template-minimal .invite-location{background:#ece7dd;color:#2f3834}
      .template-minimal .invite-location p{color:#69716b}
      .template-minimal .invite-map-link{color:#755126}
      .template-minimal .invite-map-link:hover{color:#4e3518}
      .template-minimal .invite-contact{color:rgba(47,56,52,.8);border-color:rgba(47,56,52,.2)}
    </style></head><body>${body}</body></html>`;
  }

  function renderModal() {
    const root = $("#modal-root");
    if (!state.modal) {
      root.innerHTML = "";
      return;
    }
    if (state.modal.type === "publish-progress") {
      const progress = state.publishProgress;
      if (!progress) {
        root.innerHTML = "";
        return;
      }
      const icons = { pending: "○", active: "●", done: "✓", skipped: "–", error: "×" };
      const rows = progress.stages.map((stage) => {
        const detail = stage.detail ? `<span class="publish-progress-detail">${escapeHtml(stage.detail)}</span>` : "";
        return `<div class="publish-progress-row is-${stage.status}"><span class="publish-progress-icon" aria-hidden="true">${icons[stage.status] || "○"}</span><div><strong>${escapeHtml(stage.label)}</strong>${detail}</div></div>`;
      }).join("");
      const failed = Boolean(progress.error);
      root.innerHTML = `<div class="modal-backdrop" ${failed ? 'data-action="close-modal"' : ""}><div class="modal publish-progress-modal" role="dialog" aria-modal="true" aria-label="发布进度" data-modal-shell>
        <div class="modal-head"><h3>${failed ? "发布未完成" : "正在发布邀请函"}</h3>${failed ? '<button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>' : ""}</div>
        <div class="modal-body">
          ${failed ? `<p class="publish-progress-error">${escapeHtml(progress.error)}</p>` : '<p class="field-hint">进度会随上传步骤更新，期间请不要关闭窗口。</p>'}
          <div class="publish-progress-list">${rows}</div>
          <p class="publish-progress-meta" data-publish-elapsed></p>
        </div>
        ${failed ? '<div class="modal-foot"><button class="button secondary" data-action="close-modal">关闭</button></div>' : ""}
      </div></div>`;
      updatePublishElapsed();
      return;
    }
    if (state.modal.type === "preview") {
      root.innerHTML = `<div class="modal-backdrop preview-backdrop" data-action="close-modal"><div class="modal preview-modal" role="dialog" aria-modal="true" aria-label="邀请函预览" data-modal-shell><div class="modal-head"><h3>当前邀请函预览</h3><button class="modal-close" data-action="close-modal" aria-label="关闭">×</button></div><div class="modal-body"><div class="phone-frame" id="modal-phone-preview"></div></div></div></div>`;
      renderPhonePreview("#modal-phone-preview");
      return;
    }
    if (state.modal.type === "publish-success") {
      const record = state.modal.record;
      root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><div class="modal" role="dialog" aria-modal="true" aria-label="发布成功" data-modal-shell><div class="modal-head"><h3>发布完成</h3><button class="modal-close" data-action="close-modal" aria-label="关闭">×</button></div><div class="publish-success"><div class="success-emblem">✓</div><h3>邀请函已经上传</h3><p>${record.lifecycleOk === false ? "HTML 与分享卡片已上传，但自动过期规则未更新（当前密钥缺少生命周期权限）。" : "HTML 与分享卡片已上传到腾讯云 COS，目录生命周期已按当前过期月数配置。"}</p>${record.cover ? `<img class="share-card" src="${record.cover}" alt="分享卡片" />` : ""}<div class="url-box"><span>访问地址</span><strong>${escapeHtml(record.url)}</strong></div><p>自动过期时间：${escapeHtml(record.expiresAt)}</p></div><div class="modal-foot"><button class="button secondary small" data-action="copy-url">复制链接</button>${record.cover ? `<button class="button secondary small" data-action="download-card">下载卡片</button>` : ""}<button class="button primary small" data-action="download-html">下载 HTML</button></div></div></div>`;
    }
    if (state.modal.type === "share-card") {
      const cardState = state.modal;
      const body = cardState.loading
        ? `<div class="menu-empty">正在生成分享卡片…</div>`
        : cardState.error
          ? `<div class="menu-empty">卡片生成失败：${escapeHtml(cardState.error)}</div>`
          : `<img class="share-card" src="${cardState.card}" alt="分享卡片预览" /><p class="field-hint">二维码指向 ${escapeHtml(cardState.url)}。这张图会作为微信分享缩略图，发布时自动上传。</p>`;
      root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><div class="modal share-modal" role="dialog" aria-modal="true" aria-label="分享卡片" data-modal-shell><div class="modal-head"><h3>分享卡片</h3><button class="modal-close" data-action="close-modal" aria-label="关闭">×</button></div><div class="modal-body">${body}</div><div class="modal-foot"><button class="button secondary" data-action="close-modal">关闭</button>${cardState.card ? `<button class="button primary" data-action="download-card">下载卡片</button>` : ""}</div></div></div>`;
      return;
    }
    if (state.modal.type === "menu") {
      const draft = state.modal.draft;
      const categoryOptions = [...state.categories];
      if (draft.category && !categoryOptions.includes(draft.category)) categoryOptions.push(draft.category);
      categoryOptions.push("");
      root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><div class="modal" role="dialog" aria-modal="true" aria-label="编辑菜单" data-modal-shell><div class="modal-head"><h3>${draft.id ? "编辑菜品" : "新增菜品"}</h3><button class="modal-close" data-action="close-modal" aria-label="关闭">×</button></div><div class="modal-body"><div class="drawer-preview-grid"><div><div class="form-grid single">${modalField("name", "菜品名称", draft.name, true)}${modalField("price", "菜品单价（可选）", draft.price, false, "例如 ¥268，也可以留空")}${modalSelect("category", "分类", draft.category, categoryOptions)}${dishPackagePicker(draft)}${modalUpload(draft.image)}</div></div><div><div class="copy-field"><label>菜品介绍</label>${editorToolbar()}<div class="editor" contenteditable="true" data-modal-bind="contentHtml">${sanitizeHtml(draft.contentHtml || `<p>${escapeHtml(draft.description || "填写这道菜的特色和口感")}</p>`)}</div></div><div class="field-hint">使用上面的工具栏设置粗体、斜体或项目列表，保存后会直接显示在邀请函中。</div></div></div></div><div class="modal-foot"><button class="button secondary" data-action="close-modal">取消</button><button class="button primary" data-action="save-menu">保存菜品</button></div></div></div>`;
    }
    if (state.modal.type === "package") {
      const draft = state.modal.draft;
      root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><div class="modal package-modal" role="dialog" aria-modal="true" aria-label="编辑套餐" data-modal-shell><div class="modal-head"><h3>${draft.id ? "编辑套餐" : "新增套餐"}</h3><button class="modal-close" data-action="close-modal" aria-label="关闭">×</button></div><div class="modal-body"><div class="form-grid single">${modalField("name", "套餐名称", draft.name, true)}${modalField("price", "套餐价（可选）", draft.price, false, "例如 ¥1280，也可以留空")}${modalTextareaField("description", "套餐说明", draft.description, false, "例如：适合商务宴请，包含前菜、主菜和甜品")}${packageDishPicker(draft)}</div></div><div class="modal-foot"><button class="button secondary" data-action="close-modal">取消</button><button class="button primary" data-action="save-package">保存套餐</button></div></div></div>`;
    }
    if (state.modal.type === "categories") {
      const rows = state.categories.map((category, index) => {
        const count = state.dishes.filter((dish) => dish.category === category).length;
        return `<div class="category-row"><input type="text" value="${escapeHtml(category)}" data-category-index="${index}" aria-label="分类名称" /><span class="category-count">${count} 道菜</span><button class="button secondary small" data-action="rename-category" data-category-index="${index}">改名</button><button class="button ghost small danger-text" data-action="delete-category" data-category-index="${index}">删除</button></div>`;
      }).join("");
      root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><div class="modal category-modal" role="dialog" aria-modal="true" aria-label="管理分类" data-modal-shell><div class="modal-head"><h3>管理分类</h3><button class="modal-close" data-action="close-modal" aria-label="关闭">×</button></div><div class="modal-body"><p class="field-hint">分类会出现在菜品弹窗的下拉和菜品列表的筛选中。改名会同步所有菜品；删除后这些菜品会变成「未分类」。</p><div class="category-list">${rows || `<div class="menu-empty">还没有分类，在下面添加一个。</div>`}</div><div class="category-add"><input type="text" data-new-category placeholder="新分类，例如 甜品" aria-label="新分类名称" /><button class="button primary small" data-action="add-category">添加分类</button></div></div><div class="modal-foot"><button class="button secondary" data-action="close-modal">关闭</button></div></div></div>`;
    }
  }

  function dishPackagePicker(draft) {
    if (!state.menuPackages.length) return "";
    const memberOf = new Set(packagesUsingDish(draft.id).map((menuPackage) => menuPackage.id));
    const defaultPackageId = draft.id ? null : state.activePackageId;
    const rows = state.menuPackages.map((menuPackage) => {
      const checked = memberOf.has(menuPackage.id) || (!draft.id && menuPackage.id === defaultPackageId);
      return `<label class="check-row"><input type="checkbox" data-dish-package="${menuPackage.id}" ${checked ? "checked" : ""} /><span>${escapeHtml(menuPackage.name)}</span><em>${menuPackage.dishIds.length} 道菜</em></label>`;
    }).join("");
    return `<div class="field"><label>所属套餐</label><div class="check-list">${rows}</div><span class="field-hint">可多选。菜价属于菜品本身，改价会对所有包含它的套餐生效。</span></div>`;
  }

  function packageDishPicker(draft) {
    if (!state.dishes.length) {
      return `<div class="field full"><label>套餐包含菜品</label><span class="field-hint">菜品库还是空的，先到「菜品管理」新增菜品，再回来勾选。</span></div>`;
    }
    const selected = new Set((draft.dishIds || []).map(Number));
    const rows = state.dishes.map((dish) => `<label class="check-row"><input type="checkbox" data-package-dish="${dish.id}" ${selected.has(dish.id) ? "checked" : ""} /><span>${escapeHtml(dish.name)}</span><em>${dish.price ? escapeHtml(dish.price) : "未定价"}</em></label>`).join("");
    return `<div class="field full"><label>套餐包含菜品</label><div class="check-list check-list-dishes">${rows}</div><span class="field-hint">勾选的菜品会出现在这个套餐的邀请函里；同一道菜可以被多个套餐共用。</span></div>`;
  }

  function modalField(key, label, value, required = false, hint = "") {
    return `<div class="field"><label>${escapeHtml(label)}${required ? ' <span class="required">*</span>' : ""}</label><input type="text" data-modal-bind="${key}" value="${escapeHtml(value || "")}" />${hint ? `<span class="field-hint">${escapeHtml(hint)}</span>` : ""}</div>`;
  }

  function modalTextareaField(key, label, value, required = false, hint = "") {
    return `<div class="field"><label>${escapeHtml(label)}${required ? ' <span class="required">*</span>' : ""}</label><textarea data-modal-bind="${key}">${escapeHtml(value || "")}</textarea>${hint ? `<span class="field-hint">${escapeHtml(hint)}</span>` : ""}</div>`;
  }

  function modalSelect(key, label, value, options = []) {
    const list = options.length ? options : ["招牌菜", "海鲜", "主食"];
    const rows = list.map((option) => `<option value="${escapeHtml(option)}" ${value === option ? "selected" : ""}>${escapeHtml(option || "未分类")}</option>`).join("");
    return `<div class="field"><label>${escapeHtml(label)}</label><select data-modal-bind="${key}">${rows}</select></div>`;
  }

  function modalUpload(image) {
    return `<div class="field"><label>菜品图片</label>${image ? `<div class="asset-preview"><img src="${escapeHtml(image)}" alt="菜品图片" /><div class="asset-meta"><strong>当前图片</strong><button class="asset-remove" data-action="clear-modal-image">更换图片</button></div></div>` : ""}<div class="upload-zone compact" data-upload="menu-modal" role="button" tabindex="0" aria-label="上传菜品图片"><div class="upload-icon">⇧</div><strong>上传菜品图片</strong><span>比例和尺寸不限</span><input type="file" accept="image/*" data-upload-input="menu-modal" /></div></div>`;
  }

  function openMenuModal(id) {
    const existing = id ? getDish(id) : null;
    state.modal = { type: "menu", draft: clone(existing || { id: null, name: "", price: "", category: state.categories[0] || "", image: "", description: "", contentHtml: "<p></p>" }) };
    renderModal();
  }

  function openPackageModal(id) {
    const existing = id ? getMenuPackage(id) : null;
    const draft = existing
      ? { id: existing.id, name: existing.name, price: existing.price, description: existing.description, dishIds: [...existing.dishIds] }
      : { id: null, name: "", price: "", description: "", dishIds: [] };
    state.modal = { type: "package", draft: clone(draft) };
    renderModal();
  }

  function closeModal() {
    // Uploads cannot be cancelled safely once COS calls are in flight; keep the
    // progress window open until success or failure.
    if (state.publishing && state.modal?.type === "publish-progress") return;
    state.modal = null;
    renderModal();
  }

  function showToast(message, type = "") {
    const region = $("#toast-region");
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    region.appendChild(toast);
    setTimeout(() => toast.remove(), 2800);
  }

  function addCategory() {
    const input = $("[data-new-category]");
    const name = input?.value.trim() || "";
    if (!name) {
      showToast("请输入分类名称", "error");
      return;
    }
    if (state.categories.includes(name)) {
      showToast("已经有这个分类了", "error");
      return;
    }
    state.categories.push(name);
    persist();
    renderStep();
    renderModal();
    showToast("分类已添加", "success");
  }

  function renameCategory(index) {
    const original = state.categories[index];
    if (!original) return;
    const input = $(`[data-category-index="${index}"]`);
    const name = input?.value.trim() || "";
    if (!name) {
      showToast("分类名称不能为空", "error");
      return;
    }
    if (name === original) {
      renderModal();
      return;
    }
    if (state.categories.some((category, i) => i !== index && category === name)) {
      showToast("已经有这个分类了", "error");
      return;
    }
    state.categories[index] = name;
    state.dishes = state.dishes.map((dish) => (dish.category === original ? { ...dish, category: name } : dish));
    if (state.menuFilter === original) state.menuFilter = name;
    persist();
    renderStep();
    renderModal();
    showToast("分类已改名", "success");
  }

  function deleteCategory(index) {
    const name = state.categories[index];
    if (!name) return;
    const affected = state.dishes.filter((dish) => dish.category === name);
    const message = affected.length
      ? `「${name}」下有 ${affected.length} 道菜，删除后它们会变成「未分类」，确定吗？`
      : `确定删除分类「${name}」吗？`;
    if (!window.confirm(message)) return;
    state.categories = state.categories.filter((category, i) => i !== index);
    if (affected.length) {
      state.dishes = state.dishes.map((dish) => (dish.category === name ? { ...dish, category: "" } : dish));
    }
    if (state.menuFilter === name) state.menuFilter = "全部";
    persist();
    renderStep();
    renderModal();
    showToast("分类已删除");
  }

  async function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  // Phone photos are routinely 8–12 MB each. Base64 adds another third, so a
  // few originals would blow past the publish body limit. Downscale on upload
  // and again when inlining, and let the canvas re-encode strip EXIF metadata.
  const IMAGE_MAX_EDGE = { logo: 512, hero: 1600, share: 1600, background: 1920, environment: 1600, "menu-modal": 1280 };

  function dataUrlBytes(dataUrl) {
    const base64 = String(dataUrl).split(",")[1] || "";
    return Math.round((base64.length * 3) / 4);
  }

  function canvasHasTransparency(context, width, height) {
    try {
      const { data } = context.getImageData(0, 0, width, height);
      for (let index = 3; index < data.length; index += 4 * 5) {
        if (data[index] < 250) return true;
      }
    } catch (error) {
      // Treat an unreadable canvas as opaque; JPEG output is still valid.
    }
    return false;
  }

  async function compressImageDataUrl(dataUrl, { maxEdge = 1600, quality = 0.82 } = {}) {
    const originalBytes = dataUrlBytes(dataUrl);
    const mime = (/^data:(image\/[a-z0-9.+-]+);base64,/i.exec(dataUrl) || [])[1]?.toLowerCase() || "";
    try {
      if (!mime || !/^image\/(?:png|jpe?g|webp)$/.test(mime)) {
        return { dataUrl, bytes: originalBytes, changed: false };
      }
      const image = await loadImage(dataUrl);
      const longest = Math.max(image.naturalWidth || 0, image.naturalHeight || 0);
      if (!longest) return { dataUrl, bytes: originalBytes, changed: false };
      const scale = Math.min(1, maxEdge / longest);
      if (scale === 1 && originalBytes < 600 * 1024) return { dataUrl, bytes: originalBytes, changed: false };
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) return { dataUrl, bytes: originalBytes, changed: false };
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      // JPEG has no alpha channel, so only PNG/WebP need the pixel scan.
      const keepAlpha = mime !== "image/jpeg" && canvasHasTransparency(context, canvas.width, canvas.height);
      const output = canvas.toDataURL(keepAlpha ? "image/png" : "image/jpeg", quality);
      const bytes = dataUrlBytes(output);
      if (bytes >= originalBytes) return { dataUrl, bytes: originalBytes, changed: false };
      return { dataUrl: output, bytes, changed: true };
    } catch (error) {
      console.warn("image compression skipped", error);
      return { dataUrl, bytes: originalBytes, changed: false };
    }
  }

  async function uploadImage(file, kind) {
    const original = await readFile(file);
    const optimized = await compressImageDataUrl(original, { maxEdge: IMAGE_MAX_EDGE[kind] || 1600 });
    const result = await apiJson("/api/uploads", { method: "POST", body: JSON.stringify({ data: optimized.dataUrl }) });
    return { path: result.path, originalBytes: file.size, bytes: optimized.bytes, changed: optimized.changed };
  }

  async function handleUpload(kind, files) {
    const images = Array.from(files || []).filter((file) => file.type.startsWith("image/"));
    if (!images.length) return;
    try {
      const uploaded = await Promise.all(images.map((file) => uploadImage(file, kind)));
      const data = uploaded.map((item) => item.path);
      const savedBytes = uploaded.reduce((total, item) => total + Math.max(0, item.originalBytes - item.bytes), 0);
      if (kind === "logo") state.restaurant.logo = data[0];
      if (kind === "hero") state.restaurant.heroImage = data[0];
      if (kind === "background") state.restaurant.backgroundImage = data[0];
      if (kind === "share") state.restaurant.shareBackground = data[0];
      if (kind === "environment") state.restaurant.environmentImages.push(...data);
      if (kind === "menu-modal" && state.modal?.type === "menu") state.modal.draft.image = data[0];
      persist();
      markSaved();
      if (kind === "menu-modal") renderModal();
      else renderStep();
      renderPhonePreview();
      showToast(
        savedBytes > 32 * 1024
          ? `已添加 ${data.length} 张图片，压缩后节省 ${formatBytes(savedBytes)}`
          : `已添加 ${data.length} 张图片`,
        "success"
      );
    } catch (error) {
      showToast("图片读取失败，请换一张图片重试", "error");
    }
  }

  function updateStateFromBinding(target) {
    const path = target.dataset.bind;
    if (!path) return;
    const value = target.isContentEditable ? target.innerHTML : target.value;
    setPath(path, path === "guest.packageId" ? Number(value) : value);
    if (path === "guest.name") {
      const guestName = String(value || "").trim();
      if (guestName && AUTO_GREETING.test(state.copy.greeting || "")) {
        state.copy.greeting = `尊敬的「${guestName}」您好！`;
      }
    }
    if (path === "guest.packageId") {
      saveAndRefreshPreview();
      renderGuestStepKeepingScroll();
      return;
    }
    saveAndRefreshPreview();
    updateGuestSummary();
  }

  function updateModalBinding(target) {
    if (!state.modal?.draft || !target.dataset.modalBind) return;
    const key = target.dataset.modalBind;
    state.modal.draft[key] = target.isContentEditable ? target.innerHTML : target.value;
    if (key === "contentHtml") state.modal.draft.description = stripHtml(target.innerHTML).trim();
  }

  async function apiJson(url, options = {}) {
    let response;
    try {
      response = await fetch(url, { headers: { "content-type": "application/json", ...(options.headers || {}) }, ...options });
    } catch (error) {
      // fetch() only rejects when the request never reached the local server.
      // COS and API failures still come back as JSON with a readable message.
      console.error(`request failed: ${url}`, error);
      throw new Error("本地服务未响应。请重启应用后重试；桌面版重启会自动恢复。");
    }
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = { message: "服务返回了无法识别的内容" };
    }
    if (!response.ok) throw new Error(payload.message || `请求失败（${response.status}）`);
    return payload;
  }

  async function refreshCosStatus() {
    try {
      state.cosStatus = await apiJson("/api/oss/status");
    } catch (error) {
      state.cosStatus = { configured: false, missing: [], message: "本地发布服务未启动" };
    }
    if (state.currentView === "settings" || state.currentStep === 3) renderStep();
  }

  async function loadRecords(page = 1) {
    const target = Math.max(1, Number(page) || 1);
    state.records.loading = true;
    try {
      const data = await apiJson(`/api/records?page=${target}&pageSize=${state.records.pageSize}`);
      const pageSize = Number(data.pageSize) || state.records.pageSize;
      const total = Number(data.total) || 0;
      state.records = {
        items: Array.isArray(data.records) ? data.records : [],
        total,
        page: Number(data.page) || target,
        pageSize,
        pages: Math.max(1, Math.ceil(total / pageSize)),
        loading: false
      };
      state.recordCount = total;
    } catch (error) {
      state.records.loading = false;
      showToast(`发布记录读取失败：${error.message}`, "error");
    }
    if (state.currentView === "history") renderStep();
  }

  function missingCosCredentialNames(status) {
    const labels = {
      TENCENT_SECRET_ID: "SecretId",
      TENCENT_SECRET_KEY: "SecretKey"
    };
    return (status?.missing || []).map((name) => labels[name] || name);
  }

  async function saveEnteredCosCredentials() {
    const secretIdInput = $("[data-credential='secretId']");
    const secretKeyInput = $("[data-credential='secretKey']");
    const secretId = secretIdInput?.value.trim() || "";
    const secretKey = secretKeyInput?.value.trim() || "";
    if (!secretId && !secretKey) return;

    await apiJson("/api/oss/credentials", {
      method: "POST",
      body: JSON.stringify({ secretId, secretKey })
    });
    if (secretIdInput) secretIdInput.value = "";
    if (secretKeyInput) secretKeyInput.value = "";
  }

  async function testCosConnection() {
    const statusNode = $("#cos-status");
    if (statusNode) statusNode.textContent = "正在测试 COS 连接…";
    try {
      await saveEnteredCosCredentials();
      state.cosStatus = await apiJson("/api/oss/status");
      if (!state.cosStatus.configured) {
        const missing = missingCosCredentialNames(state.cosStatus);
        renderStep();
        showToast(`还需要填写 ${missing.join(" 和 ")}，再测试 COS 连接`, "error");
        return;
      }
      const result = await apiJson("/api/oss/test", {
        method: "POST",
        body: JSON.stringify({
          bucket: state.settings.cosBucket,
          region: state.settings.cosRegion,
          publicBaseUrl: state.settings.cosPublicBaseUrl,
          prefix: state.settings.ossPrefix,
          expiryMonths: state.settings.expiryMonths
        })
      });
      state.cosStatus = { configured: true, bucket: result.bucket, region: result.region };
      showToast("COS 连接成功", "success");
    } catch (error) {
      state.cosStatus = { configured: false, missing: [], message: error.message };
      showToast(error.message, "error");
    }
    renderStep();
  }

  async function saveSettings() {
    try {
      await saveEnteredCosCredentials();
      persist();
      state.cosStatus = await apiJson("/api/oss/status");
      renderStep();
      if (state.cosStatus.configured) {
        showToast("COS 配置已保存", "success");
      } else {
        const missing = missingCosCredentialNames(state.cosStatus);
        showToast(`配置已保存，还需要填写 ${missing.join(" 和 ")}`, "error");
      }
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  const PUBLISH_STAGE_DEFS = [
    { id: "inline", label: "压缩并内联图片" },
    { id: "cover", label: "生成微信分享卡片" },
    { id: "request", label: "提交发布任务" },
    { id: "upload-cover", label: "上传分享卡片" },
    { id: "upload-html", label: "上传邀请函 HTML" },
    { id: "lifecycle", label: "配置自动过期规则" },
    { id: "record", label: "保存发布记录" }
  ];

  let publishElapsedTimer = null;

  function beginPublishProgress() {
    state.publishProgress = {
      stages: PUBLISH_STAGE_DEFS.map((stage) => ({ ...stage, status: "pending", detail: "" })),
      error: "",
      startedAt: Date.now()
    };
    state.modal = { type: "publish-progress" };
    stopPublishTimer();
    publishElapsedTimer = setInterval(updatePublishElapsed, 1000);
    renderModal();
  }

  function stopPublishTimer() {
    if (publishElapsedTimer) {
      clearInterval(publishElapsedTimer);
      publishElapsedTimer = null;
    }
  }

  function updatePublishElapsed() {
    const label = $("[data-publish-elapsed]");
    if (!label || !state.publishProgress) return;
    const seconds = Math.max(0, Math.round((Date.now() - state.publishProgress.startedAt) / 1000));
    label.textContent = `已用时 ${seconds} 秒`;
  }

  function markPublishRequestSent() {
    const stage = state.publishProgress?.stages.find((item) => item.id === "request");
    if (!stage || stage.status !== "active") return;
    stage.status = "done";
    stage.detail = "本地服务已开始上传";
    if (state.modal?.type === "publish-progress") renderModal();
  }

  function setPublishStage(id, status, detail = "") {
    const stage = state.publishProgress?.stages.find((item) => item.id === id);
    if (!stage) return;
    stage.status = status;
    if (detail) stage.detail = detail;
    if (state.modal?.type === "publish-progress") renderModal();
  }

  // The publish endpoint streams one JSON event per line: stage start/done,
  // then a final result or error. Reading the stream lets the modal follow the
  // COS upload instead of showing an indefinite spinner.
  async function streamPublish(payload, onEvent) {
    let response;
    try {
      response = await fetch("/api/invitations/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch (error) {
      console.error("publish request failed", error);
      throw new Error("本地服务未响应。请重启应用后重试；桌面版重启会自动恢复。");
    }
    if (!response.ok) {
      let data = {};
      try {
        data = await response.json();
      } catch (error) {
        data = {};
      }
      throw new Error(data.message || `发布请求失败（${response.status}）`);
    }
    if (!response.body) {
      return await response.json();
    }
    // Older servers answered with a single JSON document; keep that path
    // working when the page files and the running server are out of sync.
    if (!(response.headers.get("content-type") || "").includes("application/x-ndjson")) {
      return await response.json();
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let result = null;
    let failure = "";
    const handleLine = (line) => {
      if (!line.trim()) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch (error) {
        return;
      }
      if (event.type === "result") {
        result = event.payload;
        return;
      }
      if (event.type === "error") {
        failure = event.message || "发布失败";
        return;
      }
      if (event.stage) {
        onEvent?.(event);
      }
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
      }
    }
    buffer += decoder.decode();
    handleLine(buffer);
    if (failure) throw new Error(failure);
    if (!result) throw new Error("上传中断，请重试");
    return result;
  }

  async function publish() {
    if (state.publishing) return;
    state.publishing = true;
    beginPublishProgress();
    renderStep();
    const configuredDomain = String(state.settings.domain || "").trim();
    const publicBaseUrl = configuredDomain && !configuredDomain.includes("invite.example.com") ? configuredDomain : state.settings.cosPublicBaseUrl;
    try {
      setPublishStage("inline", "active", "准备图片…");
      const [{ hash, path }, html] = await Promise.all([
        resolvePublishPath(),
        buildInvitationHtml(({ done, total }) => {
          if (!total) {
            setPublishStage("inline", "done", "没有需要内联的图片");
            return;
          }
          setPublishStage("inline", done >= total ? "done" : "active", `${done}/${total} 张图片`);
        })
      ]);
      const shareUrl = `${String(publicBaseUrl).replace(/\/$/, "")}/${path}`;
      setPublishStage("cover", "active");
      let cover = "";
      try {
        cover = await generateShareCard(shareUrl);
        setPublishStage("cover", "done", "1200×630");
      } catch (error) {
        cover = "";
        setPublishStage("cover", "skipped", "卡片生成失败，将只上传邀请函");
      }
      // The server caps request bodies at 32 MB; fail with a readable message
      // here instead of letting an oversized POST die on the wire.
      if (html.length + cover.length > 28 * 1024 * 1024) {
        throw new Error("邀请函内容仍然超过 28 MB，请减少图片数量或尺寸后再发布");
      }
      const menuPackage = getGuestMenuPackage();
      const menuDishes = getGuestMenuDishes();
      const includedIds = new Set(getPackageDishes(menuPackage).map((dish) => Number(dish.id)));
      const extraCount = menuDishes.filter((dish) => !includedIds.has(Number(dish.id))).length;
      const packageName = menuPackage
        ? `${menuPackage.name}${extraCount ? ` · 加点 ${extraCount} 道` : ""}`
        : (menuDishes.length ? "单点菜品" : "");
      const record = {
        hash,
        key: path,
        guest: state.guest.name || "未命名客人",
        date: state.guest.date || "",
        arrivalDate: state.guest.arrivalDate || state.guest.date || "",
        time: state.guest.time || "",
        partySize: state.guest.partySize || "",
        table: state.guest.table || "",
        packageName,
        packagePrice: String(menuPackage?.price || "").trim(),
        dishCount: menuDishes.length,
        dishes: menuDishes.map((item) => ({ name: item.name, price: String(item.price || "").trim() })),
        generatedAt: new Date().toLocaleString("zh-CN", { hour12: false })
      };
      setPublishStage("request", "active", "等待本地服务响应…");
      const result = await streamPublish({
        bucket: state.settings.cosBucket,
        region: state.settings.cosRegion,
        publicBaseUrl,
        prefix: state.settings.ossPrefix,
        expiryMonths: state.settings.expiryMonths,
        key: path,
        html,
        cover,
        share: {
          title: `${state.restaurant.name || "邀请函"} · ${state.copy.title || "诚邀您莅临"}`,
          description: `到店 ${formatDateLong(state.guest.arrivalDate || state.guest.date)} ${state.guest.time || ""} · ${state.guest.partySize || ""}`.trim()
        },
        record
      }, (event) => {
        markPublishRequestSent();
        setPublishStage(event.stage, event.status === "start" ? "active" : event.status, event.detail || "");
      });
      markPublishRequestSent();
      const storedRecord = { ...record, url: result.url, expiresAt: result.expiresAt, cover, lifecycleOk: result.lifecycle ? result.lifecycle.ok !== false : true };
      stopPublishTimer();
      state.publishing = false;
      state.publishProgress = null;
      state.recordCount = Number.isFinite(result.recordCount) ? result.recordCount : state.recordCount + 1;
      state.latestRecord = { guest: storedRecord.guest, url: storedRecord.url, generatedAt: storedRecord.generatedAt, expiresAt: storedRecord.expiresAt };
      state.modal = { type: "publish-success", record: storedRecord };
      renderStep();
      renderModal();
      loadRecords(1);
      showToast("邀请函已上传到腾讯云 COS", "success");
    } catch (error) {
      state.publishing = false;
      stopPublishTimer();
      if (state.publishProgress) {
        state.publishProgress.error = error.message || "发布失败";
        // Prefer the running step; if the request failed before any server
        // stage started, flag the next pending step so the failure has a home.
        const failedStage = state.publishProgress.stages.find((stage) => stage.status === "active")
          || state.publishProgress.stages.find((stage) => stage.status === "pending");
        if (failedStage) failedStage.status = "error";
      }
      renderStep();
      if (state.modal?.type === "publish-progress") renderModal();
      showToast(state.publishProgress?.error || "发布失败", "error");
    }
  }
  function copyUrl() {
    const record = state.modal?.record;
    if (!record) return;
    navigator.clipboard?.writeText(record.url).then(() => showToast("链接已复制", "success"), () => showToast("复制失败，请手动选择链接", "error"));
  }

  async function downloadHtml() {
    const record = state.modal?.record;
    if (!record) return;
    const html = record.html || (await buildInvitationHtml());
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${slugify(record.guest)}-invitation.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    showToast("HTML 已下载", "success");
  }

  document.addEventListener("click", (event) => {
    const target = event.target.closest("button, [data-upload], .modal-backdrop, [data-package-card]");
    if (!target) return;
    if (target.matches(".modal-backdrop") && event.target.closest("[data-modal-shell]")) return;
    if (target.dataset.step !== undefined) {
      state.currentView = "invite";
      state.currentStep = Number(target.dataset.step);
      persist();
      renderStep();
      return;
    }
    if (target.dataset.view) {
      state.currentView = target.dataset.view;
      persist();
      renderStep();
      if (state.currentView === "history") loadRecords(state.records.page);
      return;
    }
    if (target.dataset.menuFilter) {
      state.menuFilter = target.dataset.menuFilter;
      state.dishPage = 1;
      renderStep();
      return;
    }
    if (target.dataset.dishPage !== undefined) {
      state.dishPage = Number(target.dataset.dishPage) || 1;
      renderStep();
      return;
    }
    if (target.dataset.packagePage !== undefined) {
      state.packagePage = Number(target.dataset.packagePage) || 1;
      renderStep();
      return;
    }
    if (target.dataset.deleteRecord !== undefined) {
      deleteRecord(Number(target.dataset.deleteRecord));
      return;
    }
    if (target.dataset.historyPage !== undefined) {
      loadRecords(Number(target.dataset.historyPage) || 1);
      return;
    }
    if (target.dataset.template) {
      state.template = target.dataset.template;
      saveAndRefreshPreview();
      renderStep();
      return;
    }
    const action = target.dataset.action;
    if (action === "next-step") {
      state.currentView = "invite";
      state.currentStep = Math.min(3, state.currentStep + 1);
      persist();
      renderStep();
      return;
    }
    if (action === "prev-step") {
      state.currentStep = Math.max(0, state.currentStep - 1);
      persist();
      renderStep();
      return;
    }
    if (action === "go-invite") {
      state.currentView = "invite";
      state.currentStep = 0;
      persist();
      renderStep();
      return;
    }
    if (action === "go-dishes") {
      state.currentView = "dishes";
      state.activePackageId = Number(target.dataset.packageId) || state.activePackageId;
      state.menuFilter = "全部";
      persist();
      renderStep();
      return;
    }
    if (action === "go-settings") {
      state.currentView = "settings";
      persist();
      renderStep();
      return;
    }
    if (action === "open-preview") {
      state.modal = { type: "preview" };
      renderModal();
      return;
    }
    if (action === "share-card") {
      openShareCard();
      return;
    }
    if (action === "download-card") {
      const dataUrl = state.modal?.card || state.modal?.record?.cover;
      if (!dataUrl) return;
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = `${slugify(state.guest.name || "invite")}-share-card.jpg`;
      link.click();
      showToast("分享卡片已下载", "success");
      return;
    }
    if (action === "close-modal") {
      closeModal();
      return;
    }
    if (action === "new-menu") {
      openMenuModal();
      return;
    }
    if (action === "new-package") {
      openPackageModal();
      return;
    }
    if (action === "edit-package") {
      openPackageModal(target.dataset.packageId);
      return;
    }
    if (action === "delete-package") {
      const packageToDelete = getMenuPackage(target.dataset.packageId);
      if (!packageToDelete || state.menuPackages.length <= 1) {
        showToast("至少保留一个套餐", "error");
        return;
      }
      if (window.confirm(`确定删除「${packageToDelete.name}」吗？菜品会保留在菜品库里。`)) {
        state.menuPackages = state.menuPackages.filter((menuPackage) => menuPackage.id !== packageToDelete.id);
        if (state.activePackageId === packageToDelete.id) state.activePackageId = state.menuPackages[0].id;
        if (state.guest.packageId === packageToDelete.id) state.guest.packageId = 0;
        saveAndRefreshPreview();
        renderStep();
        showToast("套餐已删除");
      }
      return;
    }
    if (action === "edit-dish") {
      openMenuModal(target.dataset.id);
      return;
    }
    if (action === "delete-dish") {
      const dish = getDish(target.dataset.id);
      if (!dish) return;
      const usedBy = packagesUsingDish(dish.id);
      const message = usedBy.length
        ? `「${dish.name}」还在 ${usedBy.length} 个套餐里（${usedBy.map((menuPackage) => menuPackage.name).join("、")}），删除后会从这些套餐一起移除，确定吗？`
        : `确定删除「${dish.name}」吗？`;
      if (window.confirm(message)) {
        state.dishes = state.dishes.filter((entry) => entry.id !== dish.id);
        state.menuPackages.forEach((menuPackage) => {
          menuPackage.dishIds = (menuPackage.dishIds || []).filter((id) => id !== dish.id);
        });
        state.guest.dishIds = (state.guest.dishIds || []).filter((id) => id !== dish.id);
        saveAndRefreshPreview();
        renderStep();
        showToast("菜品已删除");
      }
      return;
    }
    if (action === "save-menu") {
      const draft = state.modal?.draft;
      if (!draft?.name.trim()) {
        showToast("请先填写菜品名称", "error");
        return;
      }
      const memberPackageIds = $$("[data-dish-package]").filter((input) => input.checked).map((input) => Number(input.dataset.dishPackage));
      const dish = { ...draft, description: stripHtml(draft.contentHtml).trim() };
      if (dish.id) {
        state.dishes = state.dishes.map((entry) => entry.id === dish.id ? dish : entry);
      } else {
        dish.id = nextDishId(state.dishes);
        state.dishes.push(dish);
      }
      state.menuPackages.forEach((menuPackage) => {
        const shouldInclude = memberPackageIds.includes(menuPackage.id);
        const includes = menuPackage.dishIds.includes(dish.id);
        if (shouldInclude && !includes) menuPackage.dishIds = [...menuPackage.dishIds, dish.id];
        if (!shouldInclude && includes) menuPackage.dishIds = menuPackage.dishIds.filter((id) => id !== dish.id);
      });
      closeModal();
      saveAndRefreshPreview();
      renderStep();
      showToast("菜品已保存", "success");
      return;
    }
    if (action === "save-package") {
      const draft = state.modal?.draft;
      if (!draft?.name.trim()) {
        showToast("请先填写套餐名称", "error");
        return;
      }
      const selectedDishIds = $$("[data-package-dish]").filter((input) => input.checked).map((input) => Number(input.dataset.packageDish));
      if (draft.id) {
        const packageToUpdate = getMenuPackage(draft.id);
        if (packageToUpdate) {
          packageToUpdate.name = draft.name.trim();
          packageToUpdate.price = String(draft.price || "").trim();
          packageToUpdate.description = draft.description.trim();
          packageToUpdate.dishIds = selectedDishIds;
        }
      } else {
        const newPackage = { id: Date.now(), name: draft.name.trim(), price: String(draft.price || "").trim(), description: draft.description.trim(), dishIds: selectedDishIds };
        state.menuPackages.push(newPackage);
        state.activePackageId = newPackage.id;
        state.menuFilter = "全部";
      }
      closeModal();
      saveAndRefreshPreview();
      renderStep();
      showToast("套餐已保存", "success");
      return;
    }
    if (action === "manage-categories") {
      state.modal = { type: "categories" };
      renderModal();
      return;
    }
    if (action === "add-category") {
      addCategory();
      return;
    }
    if (action === "rename-category") {
      renameCategory(Number(target.dataset.categoryIndex));
      return;
    }
    if (action === "delete-category") {
      deleteCategory(Number(target.dataset.categoryIndex));
      return;
    }
    if (action === "clear-extra-dishes") {
      state.guest.dishIds = [];
      saveAndRefreshPreview();
      renderGuestStepKeepingScroll();
      return;
    }
    if (action === "clear-upload") {
      const kind = target.dataset.uploadKind;
      if (kind === "logo") state.restaurant.logo = "";
      if (kind === "hero") state.restaurant.heroImage = "";
      if (kind === "background") state.restaurant.backgroundImage = "";
      if (kind === "share") state.restaurant.shareBackground = "";
      saveAndRefreshPreview();
      renderStep();
      return;
    }
    if (action === "remove-environment") {
      state.restaurant.environmentImages.splice(Number(target.dataset.index), 1);
      saveAndRefreshPreview();
      renderStep();
      return;
    }
    if (action === "clear-modal-image" && state.modal?.type === "menu") {
      state.modal.draft.image = "";
      renderModal();
      return;
    }
    if (action === "publish") {
      publish();
      return;
    }
    if (action === "test-oss") {
      testCosConnection();
      return;
    }
    if (action === "copy-url") {
      copyUrl();
      return;
    }
    if (action === "download-html") {
      downloadHtml();
      return;
    }
    if (action === "save-settings") {
      saveSettings();
      return;
    }
    if (action === "save-draft") {
      persist();
      showToast("配置已保存", "success");
      return;
    }
    if (target.dataset.upload) {
      const input = target.querySelector("input[type=file]");
      if (input) input.click();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const zone = event.target.closest("[data-upload][role='button']");
    if (!zone) return;
    event.preventDefault();
    zone.querySelector("input[type=file]")?.click();
  });

  document.addEventListener("change", (event) => {
    const target = event.target;
    if (target.matches("input[type=file][data-upload-input]")) {
      handleUpload(target.dataset.uploadInput, target.files);
      target.value = "";
      return;
    }
    if (target.matches("input[data-extra-dish]")) {
      const id = Number(target.dataset.extraDish);
      const selected = new Set((state.guest.dishIds || []).map(Number));
      if (target.checked) selected.add(id);
      else selected.delete(id);
      state.guest.dishIds = [...selected];
      saveAndRefreshPreview();
      updateGuestSummary();
      updateExtraDishSummary();
      return;
    }
    if (target.matches("[data-bind]")) updateStateFromBinding(target);
    if (target.matches("[data-modal-bind]") && !target.isContentEditable) updateModalBinding(target);
  });

  let dishSearchTimer = null;

  async function deleteRecord(id) {
    if (!id) return;
    if (!window.confirm("从列表删除这条发布记录？已上传的文件不会被删除。")) return;
    try {
      await apiJson(`/api/records/${id}`, { method: "DELETE" });
      const targetPage = state.records.items.length <= 1 && state.records.page > 1 ? state.records.page - 1 : state.records.page;
      await loadRecords(targetPage);
      showToast("记录已删除", "success");
    } catch (error) {
      showToast(`删除失败：${error.message}`, "error");
    }
  }

  document.addEventListener("input", (event) => {
    const target = event.target;
    if (target.matches("[data-dish-search]")) {
      state.dishQuery = target.value;
      state.dishPage = 1;
      clearTimeout(dishSearchTimer);
      dishSearchTimer = setTimeout(() => {
        renderStep();
        const input = $("[data-dish-search]");
        if (input) {
          input.focus();
          const length = input.value.length;
          input.setSelectionRange?.(length, length);
        }
      }, 160);
      return;
    }
    if (target.matches("[data-bind]")) updateStateFromBinding(target);
    if (target.matches("[data-modal-bind]")) updateModalBinding(target);
  });

  document.addEventListener("dragover", (event) => {
    const zone = event.target.closest("[data-upload]");
    if (!zone) return;
    event.preventDefault();
    zone.classList.add("dragover");
  });

  document.addEventListener("dragleave", (event) => {
    const zone = event.target.closest("[data-upload]");
    if (zone) zone.classList.remove("dragover");
  });

  document.addEventListener("drop", (event) => {
    const zone = event.target.closest("[data-upload]");
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove("dragover");
    handleUpload(zone.dataset.upload, event.dataTransfer.files);
  });

  document.addEventListener("click", (event) => {
    const commandButton = event.target.closest("[data-command]");
    if (!commandButton) return;
    event.preventDefault();
    const editor = commandButton.closest(".copy-field, .field")?.querySelector(".editor");
    if (!editor) return;
    editor.focus();
    document.execCommand(commandButton.dataset.command, false, null);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    if (event.target.matches("[data-new-category]")) {
      event.preventDefault();
      addCategory();
      return;
    }
    if (event.target.matches("[data-category-index]")) {
      event.preventDefault();
      renameCategory(Number(event.target.dataset.categoryIndex));
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.modal) closeModal();
  });

  function readLegacyState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (error) {
      return null;
    }
  }

  async function boot() {
    let payload = null;
    try {
      payload = await apiJson("/api/state");
    } catch (error) {
      console.error("state load failed", error);
      showToast("本地数据库连接失败，请重启应用后重试（改动不会被保存）", "error");
    }

    const legacy = readLegacyState();
    if (legacy) {
      if (payload?.state) {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        try {
          const migrated = hydrateState(legacy, { legacyStorage: true });
          await apiJson("/api/state", { method: "PUT", body: JSON.stringify({ state: serializeState(migrated) }) });
          localStorage.removeItem(STORAGE_KEY);
          payload = await apiJson("/api/state");
          showToast("浏览器里的草稿已迁移到 SQLite", "success");
        } catch (error) {
          showToast(`旧数据迁移失败：${error.message}`, "error");
        }
      }
    }

    const merged = payload?.state ? hydrateState(payload.state) : hydrateState(null);
    Object.assign(state, merged);
    state.dataSize = payload?.sizeBytes || 0;
    state.recordCount = payload?.recordCount || 0;
    state.latestRecord = payload?.latestRecord || null;
    state.ready = true;
    updateBranding();

    renderStep();
    renderPhonePreview();
    updateStorageMeter();
    refreshCosStatus();
    if (state.currentView === "history") loadRecords(1);
  }

  if (new URLSearchParams(location.search).has("debug")) {
    window.__inviteDebug = { buildInvitationHtml, inlineLocalImages, compressImageDataUrl, renderModal, renderStep, state, saveStateNow, loadRecords };
  }

  boot();
})();
