const state = {
  authMode: "login",
  user: null,
  tasks: [],
  editingTaskId: null,
  filters: {
    query: "",
    status: "all",
    priority: "all",
  },
};

const elements = {
  flash: document.querySelector("#flash"),
  authView: document.querySelector("#authView"),
  appView: document.querySelector("#appView"),
  authTitle: document.querySelector("#authTitle"),
  authHelp: document.querySelector("#authHelp"),
  authForm: document.querySelector("#authForm"),
  authUsername: document.querySelector("#authUsername"),
  authPassword: document.querySelector("#authPassword"),
  authSubmit: document.querySelector("#authSubmit"),
  loginModeButton: document.querySelector("#loginModeButton"),
  registerModeButton: document.querySelector("#registerModeButton"),
  welcomeTitle: document.querySelector("#welcomeTitle"),
  logoutButton: document.querySelector("#logoutButton"),
  totalCount: document.querySelector("#totalCount"),
  doingCount: document.querySelector("#doingCount"),
  doneCount: document.querySelector("#doneCount"),
  urgentCount: document.querySelector("#urgentCount"),
  taskForm: document.querySelector("#taskForm"),
  composerTitle: document.querySelector("#composerTitle"),
  taskSubmit: document.querySelector("#taskSubmit"),
  cancelEditButton: document.querySelector("#cancelEditButton"),
  taskTitle: document.querySelector("#taskTitle"),
  taskDescription: document.querySelector("#taskDescription"),
  taskPriority: document.querySelector("#taskPriority"),
  taskDueDate: document.querySelector("#taskDueDate"),
  taskStatus: document.querySelector("#taskStatus"),
  searchInput: document.querySelector("#searchInput"),
  statusFilter: document.querySelector("#statusFilter"),
  priorityFilter: document.querySelector("#priorityFilter"),
  todoColumn: document.querySelector("#todoColumn"),
  doingColumn: document.querySelector("#doingColumn"),
  doneColumn: document.querySelector("#doneColumn"),
  taskCardTemplate: document.querySelector("#taskCardTemplate"),
};

const priorityLabels = {
  low: "Prioridad baja",
  medium: "Prioridad media",
  high: "Prioridad alta",
};

let flashTimer = null;
const isFilePreview = window.location.protocol === "file:";

function showFlash(message, tone = "info") {
  window.clearTimeout(flashTimer);
  elements.flash.textContent = message;
  elements.flash.className = `flash ${tone}`;
  elements.flash.hidden = false;

  flashTimer = window.setTimeout(() => {
    elements.flash.hidden = true;
  }, 3200);
}

async function api(path, options = {}) {
  if (isFilePreview) {
    throw new Error(
      "Vista previa local: el diseno carga, pero el login y las tareas necesitan el servidor.",
    );
  }

  const headers = new Headers(options.headers ?? {});

  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : null;

  if (!response.ok) {
    const error = new Error(payload?.error ?? "No pude completar la accion.");
    error.status = response.status;
    throw error;
  }

  return payload;
}

function setAuthMode(mode) {
  state.authMode = mode;
  const loginMode = mode === "login";

  elements.authTitle.textContent = loginMode ? "Inicia sesion" : "Crea tu cuenta";
  elements.authHelp.textContent = loginMode
    ? 'Si es tu primera vez, cambia a "Crear cuenta" y quedara lista.'
    : "Tu cuenta queda lista al instante y entra directo al tablero.";
  elements.authSubmit.textContent = loginMode
    ? "Entrar al tablero"
    : "Crear cuenta";
  elements.loginModeButton.classList.toggle("active", loginMode);
  elements.registerModeButton.classList.toggle("active", !loginMode);
  elements.authPassword.setAttribute(
    "autocomplete",
    loginMode ? "current-password" : "new-password",
  );
}

function resetComposer() {
  state.editingTaskId = null;
  elements.taskForm.reset();
  elements.taskPriority.value = "medium";
  elements.taskStatus.value = "todo";
  elements.composerTitle.textContent = "Nueva tarea";
  elements.taskSubmit.textContent = "Guardar tarea";
  elements.cancelEditButton.hidden = true;
}

function setComposerTask(task) {
  state.editingTaskId = task.id;
  elements.composerTitle.textContent = "Editar tarea";
  elements.taskSubmit.textContent = "Guardar cambios";
  elements.cancelEditButton.hidden = false;
  elements.taskTitle.value = task.title;
  elements.taskDescription.value = task.description;
  elements.taskPriority.value = task.priority;
  elements.taskDueDate.value = task.dueDate;
  elements.taskStatus.value = task.status;
  elements.taskTitle.focus();
}

function getFilteredTasks() {
  return state.tasks.filter((task) => {
    const query = state.filters.query.trim().toLowerCase();
    const matchesQuery =
      !query ||
      task.title.toLowerCase().includes(query) ||
      task.description.toLowerCase().includes(query);
    const matchesStatus =
      state.filters.status === "all" || task.status === state.filters.status;
    const matchesPriority =
      state.filters.priority === "all" ||
      task.priority === state.filters.priority;

    return matchesQuery && matchesStatus && matchesPriority;
  });
}

function getUrgentCount(tasks) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return tasks.filter((task) => {
    if (!task.dueDate || task.status === "done") {
      return false;
    }

    const due = new Date(`${task.dueDate}T00:00:00`);
    const daysLeft = Math.round((due - today) / 86400000);
    return daysLeft <= 1;
  }).length;
}

function describeDueDate(dueDate) {
  if (!dueDate) {
    return {
      text: "Sin fecha limite",
      className: "task-due-badge on-track",
    };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(`${dueDate}T00:00:00`);
  const diffDays = Math.round((due - today) / 86400000);

  if (diffDays < 0) {
    return {
      text: `Vencida desde ${Math.abs(diffDays)} dia${Math.abs(diffDays) === 1 ? "" : "s"}`,
      className: "task-due-badge overdue",
    };
  }

  if (diffDays === 0) {
    return {
      text: "Vence hoy",
      className: "task-due-badge overdue",
    };
  }

  if (diffDays === 1) {
    return {
      text: "Vence manana",
      className: "task-due-badge on-track",
    };
  }

  return {
    text: `Vence en ${diffDays} dias`,
    className: "task-due-badge on-track",
  };
}

function formatUpdatedAt(value) {
  const formatter = new Intl.DateTimeFormat("es-CO", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return `Actualizada ${formatter.format(new Date(value))}`;
}

async function loadTasks() {
  const payload = await api("/api/tasks");
  state.tasks = payload.tasks;
}

function renderStats() {
  elements.totalCount.textContent = String(state.tasks.length);
  elements.doingCount.textContent = String(
    state.tasks.filter((task) => task.status === "doing").length,
  );
  elements.doneCount.textContent = String(
    state.tasks.filter((task) => task.status === "done").length,
  );
  elements.urgentCount.textContent = String(getUrgentCount(state.tasks));
}

function renderColumn(columnElement, tasks, emptyMessage) {
  columnElement.replaceChildren();

  if (tasks.length === 0) {
    const emptyNode = document.createElement("p");
    emptyNode.className = "empty-state";
    emptyNode.textContent = emptyMessage;
    columnElement.append(emptyNode);
    return;
  }

  tasks.forEach((task, index) => {
    const fragment = elements.taskCardTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".task-card");
    const title = fragment.querySelector(".task-title");
    const description = fragment.querySelector(".task-description");
    const priorityBadge = fragment.querySelector(".task-priority-badge");
    const dueBadge = fragment.querySelector(".task-due-badge");
    const updatedBadge = fragment.querySelector(".task-updated-badge");
    const statusSelect = fragment.querySelector(".task-status-select");
    const editButton = fragment.querySelector(".task-edit-button");
    const deleteButton = fragment.querySelector(".task-delete-button");
    const dueState = describeDueDate(task.dueDate);

    card.style.setProperty("--delay", String(index));
    title.textContent = task.title;
    description.textContent = task.description || "Sin descripcion todavia.";
    priorityBadge.textContent = priorityLabels[task.priority];
    priorityBadge.classList.add(`priority-${task.priority}`);
    dueBadge.textContent = dueState.text;
    dueBadge.className = dueState.className;
    updatedBadge.textContent = formatUpdatedAt(task.updatedAt);
    statusSelect.value = task.status;

    statusSelect.addEventListener("change", async (event) => {
      try {
        await api(`/api/tasks/${task.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: event.target.value }),
        });
        await loadTasks();
        renderApp();
      } catch (error) {
        showFlash(error.message, "error");
        event.target.value = task.status;
      }
    });

    editButton.addEventListener("click", () => {
      setComposerTask(task);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    deleteButton.addEventListener("click", async () => {
      const confirmed = window.confirm(`Eliminar "${task.title}"?`);

      if (!confirmed) {
        return;
      }

      try {
        await api(`/api/tasks/${task.id}`, { method: "DELETE" });
        if (state.editingTaskId === task.id) {
          resetComposer();
        }
        await loadTasks();
        renderApp();
        showFlash("Tarea eliminada.", "info");
      } catch (error) {
        showFlash(error.message, "error");
      }
    });

    columnElement.append(fragment);
  });
}

function renderBoard() {
  const filteredTasks = getFilteredTasks();

  renderColumn(
    elements.todoColumn,
    filteredTasks.filter((task) => task.status === "todo"),
    "No hay pendientes para este filtro.",
  );
  renderColumn(
    elements.doingColumn,
    filteredTasks.filter((task) => task.status === "doing"),
    "Tu foco esta libre ahora mismo.",
  );
  renderColumn(
    elements.doneColumn,
    filteredTasks.filter((task) => task.status === "done"),
    "Todavia no hay tareas cerradas aqui.",
  );
}

function renderApp() {
  const authenticated = Boolean(state.user);

  elements.authView.hidden = authenticated;
  elements.appView.hidden = !authenticated;

  if (!authenticated) {
    return;
  }

  elements.welcomeTitle.textContent = `Hola, ${state.user.username}`;
  renderStats();
  renderBoard();
}

async function handleAuthSubmit(event) {
  event.preventDefault();

  const payload = {
    username: elements.authUsername.value.trim(),
    password: elements.authPassword.value,
  };

  try {
    const route =
      state.authMode === "login" ? "/api/auth/login" : "/api/auth/register";
    const data = await api(route, {
      method: "POST",
      body: JSON.stringify(payload),
    });

    state.user = data.user;
    elements.authForm.reset();
    resetComposer();
    await loadTasks();
    renderApp();
    showFlash(
      state.authMode === "login"
        ? "Sesion iniciada."
        : "Cuenta creada y lista para trabajar.",
      "info",
    );
  } catch (error) {
    showFlash(error.message, "error");
  }
}

async function handleTaskSubmit(event) {
  event.preventDefault();

  const payload = {
    title: elements.taskTitle.value.trim(),
    description: elements.taskDescription.value.trim(),
    priority: elements.taskPriority.value,
    dueDate: elements.taskDueDate.value,
    status: elements.taskStatus.value,
  };

  try {
    if (state.editingTaskId) {
      await api(`/api/tasks/${state.editingTaskId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      showFlash("Cambios guardados.", "info");
    } else {
      await api("/api/tasks", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      showFlash("Tarea creada.", "info");
    }

    resetComposer();
    await loadTasks();
    renderApp();
  } catch (error) {
    showFlash(error.message, "error");
  }
}

async function handleLogout() {
  try {
    await api("/api/auth/logout", { method: "POST" });
    state.user = null;
    state.tasks = [];
    resetComposer();
    renderApp();
    showFlash("Sesion cerrada.", "info");
  } catch (error) {
    showFlash(error.message, "error");
  }
}

function bindEvents() {
  elements.loginModeButton.addEventListener("click", () => setAuthMode("login"));
  elements.registerModeButton.addEventListener("click", () =>
    setAuthMode("register"),
  );
  elements.authForm.addEventListener("submit", handleAuthSubmit);
  elements.taskForm.addEventListener("submit", handleTaskSubmit);
  elements.logoutButton.addEventListener("click", handleLogout);
  elements.cancelEditButton.addEventListener("click", resetComposer);

  elements.searchInput.addEventListener("input", (event) => {
    state.filters.query = event.target.value;
    renderBoard();
  });

  elements.statusFilter.addEventListener("change", (event) => {
    state.filters.status = event.target.value;
    renderBoard();
  });

  elements.priorityFilter.addEventListener("change", (event) => {
    state.filters.priority = event.target.value;
    renderBoard();
  });
}

async function restoreSession() {
  try {
    const payload = await api("/api/auth/session");

    if (!payload.authenticated) {
      renderApp();
      return;
    }

    state.user = payload.user;
    await loadTasks();
    renderApp();
  } catch (error) {
    showFlash(error.message, "error");
  }
}

bindEvents();
setAuthMode("login");
resetComposer();

if (isFilePreview) {
  showFlash(
    "Vista previa local activa. Puedes ver el diseno, pero para usar login y tareas hace falta arrancar el servidor.",
    "info",
  );
  renderApp();
} else {
  restoreSession();
}
