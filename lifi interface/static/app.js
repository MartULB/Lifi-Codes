const find = (id) => document.getElementById(id);
const ports = { tx: find("tx-port"), rx: find("rx-port") };
const notice = find("notice");
const progress = find("progress");
const fileInput = find("file");
const messageInput = find("message");
const removeFile = find("remove-file");
const sendError = find("send-error");
const repeatCount = find("repeat");
const maxFileSize = Number(find("send-form").dataset.maxSize);
const roles = { tx: "Émetteur", rx: "Récepteur" };
const views = {
  "": { section: find("home-view"), title: "LiFi · Transmission optique" },
  "#envoyer": { section: find("send-view"), title: "Envoyer · LiFi", choice: find("send-choice") },
  "#recevoir": { section: find("receive-view"), title: "Recevoir · LiFi", choice: find("receive-choice") },
};
let currentView;
let state;
let pending = false;
let version = 0;

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function showView(focus = false) {
  const next = views[location.hash] ?? views[""];
  if (next === currentView) return;
  const previous = currentView;
  for (const view of Object.values(views)) view.section.hidden = view !== next;
  currentView = next;
  document.title = next.title;
  if (focus) {
    const target = next.choice ? next.section.querySelector("h1") : previous?.choice;
    target?.focus();
  }
}

function fillPorts(role) {
  const select = ports[role];
  const job = state[role];
  const available = state.ports.filter((port) => !port.role || port.role === role);
  const optionsKey = JSON.stringify(available);
  if (select.dataset.options !== optionsKey) {
    const previous = select.value;
    const options = [new Option("Sélectionner un port", "")];
    for (const port of available) {
      const description = port.role ? roles[port.role] : port.label;
      const option = new Option(port.name + " · " + description, port.name);
      option.disabled = port.busy && (!job.active || port.name !== job.port);
      options.push(option);
    }
    select.replaceChildren(...options);
    select.dataset.options = optionsKey;
    if (available.some((port) => port.name === previous)) select.value = previous;
  }
  if (job.active && available.some((port) => port.name === job.port)) {
    select.value = job.port;
  } else if (!select.value) {
    const matches = available.filter((port) => port.role === role && !port.busy);
    if (matches.length === 1) select.value = matches[0].name;
  }
  select.disabled = job.active || pending;
}

function syncControls() {
  if (!state) return;
  for (const role of Object.keys(ports)) fillPorts(role);
  const canUse = (role) => state.ports.some((port) => port.name === ports[role].value && !port.busy);
  find("send").disabled = pending || state.tx.active || !canUse("tx");
  find("receive").disabled = pending || state.rx.active || !canUse("rx");
  find("stop").disabled = pending || !state.rx.active || state.rx.stopping;
  find("scan").disabled = pending || state.scanning;
  find("open-folder").disabled = pending;
  repeatCount.disabled = pending || state.tx.active;
}

function render(next) {
  state = next;
  syncControls();
  let usb = "Aucun port série. Branchez une carte en USB.";
  if (state.scanning) {
    usb = "Identification des cartes USB…";
  } else if (state.ports.length) {
    const detected = state.ports.filter((port) => port.role).map((port) => roles[port.role] + " · " + port.name);
    usb = detected.length ? detected.join(" / ") : "Ports USB disponibles. Sélectionnez le port de chaque carte.";
  }
  setText(find("usb-status"), usb);
  find("usb").dataset.state = state.scanning ? "scanning" : state.ports.length ? "connected" : "idle";
  find("active-listener").hidden = !state.rx.active || state.rx.stopping;

  for (const role of Object.keys(ports)) {
    const status = find(role + "-status");
    setText(status, state[role].status);
    status.classList.toggle("error", Boolean(state[role].error));
  }

  progress.hidden = !state.tx.active;
  progress.max = state.tx.total || 1;
  if (state.tx.value === null || !state.tx.total) progress.removeAttribute("value");
  else progress.value = state.tx.value;

  const file = state.rx.file;
  find("received").hidden = !file;
  find("received-empty").hidden = Boolean(file);
  if (file) {
    const link = find("download");
    setText(link, file.name);
    link.href = "/received/" + file.path.split("/").map(encodeURIComponent).join("/");
    setText(find("received-size"), file.size.toLocaleString("fr") + " octets");
  }
}

async function refresh() {
  const current = version;
  const response = await fetch("/api/state", { cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Impossible de lire l’état du contrôleur.");
  const data = await response.json();
  if (current === version) render(data);
}

async function act(path, body) {
  if (pending) return;
  pending = true;
  version += 1;
  syncControls();
  setText(notice, "");
  try {
    const response = await fetch(path, { method: "POST", headers: { "X-LiFi-Local": "1" }, body });
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}));
      setText(notice, error || "La commande a échoué.");
    }
    await refresh();
  } catch {
    setText(notice, "Connexion au contrôleur indisponible.");
  } finally {
    pending = false;
    syncControls();
  }
}

async function poll() {
  if (!pending) {
    try {
      await refresh();
    } catch {
      setText(find("usb-status"), "Contrôleur local indisponible.");
      find("usb").dataset.state = "idle";
    }
  }
  setTimeout(poll, 1000);
}

function clearPayloadError() {
  setText(sendError, "");
  for (const input of [fileInput, messageInput]) input.removeAttribute("aria-invalid");
}

function updateAttachment() {
  const file = fileInput.files[0];
  const fileName = find("file-name");
  setText(fileName, file ? file.name : "");
  fileName.hidden = !file;
  removeFile.hidden = !file;
  clearPayloadError();
}

fileInput.addEventListener("change", updateAttachment);
messageInput.addEventListener("input", clearPayloadError);
removeFile.addEventListener("click", () => {
  fileInput.value = "";
  updateAttachment();
  fileInput.focus();
});
for (const select of Object.values(ports)) select.addEventListener("change", syncControls);
find("send-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const hasFile = fileInput.files.length > 0;
  const hasMessage = Boolean(messageInput.value.trim());
  if (hasFile === hasMessage) {
    setText(sendError, hasFile ? "Retirez le fichier ou effacez le message." : "Joignez un fichier ou saisissez un message.");
    for (const input of [fileInput, messageInput]) input.setAttribute("aria-invalid", "true");
    messageInput.focus();
    return;
  }
  const file = fileInput.files[0];
  if (file && file.size > maxFileSize) {
    setText(sendError, "Ce fichier dépasse la limite de transfert.");
    fileInput.setAttribute("aria-invalid", "true");
    fileInput.focus();
    return;
  }
  const formData = new FormData(event.currentTarget);
  formData.set("repeat", String(repeatCount.valueAsNumber));
  act(event.currentTarget.action, formData);
});
find("receive-form").addEventListener("submit", (event) => {
  event.preventDefault();
  act(event.currentTarget.action, new FormData(event.currentTarget));
});
find("stop").addEventListener("click", () => act("/api/receive/stop"));
find("open-folder").addEventListener("click", () => act("/api/receive/folder"));
find("scan").addEventListener("click", () => act("/api/scan"));
window.addEventListener("hashchange", () => showView(true));
document.addEventListener("keydown", (event) => {
  if (
    event.key === "Escape" && currentView?.choice && !event.defaultPrevented &&
    !event.isComposing && !(event.target instanceof HTMLSelectElement)
  ) {
    location.hash = "";
  }
});

showView();
updateAttachment();
poll();
