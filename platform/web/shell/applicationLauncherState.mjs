// Directory membership and pinned shortcuts are deliberately independent.
const ids = (value) => [...new Set(Array.isArray(value) ? value.filter((id) => typeof id === "string" && id) : [])];
export const normalizeApplicationQuery = (value) => String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase();

export function searchApplications(applications, query) {
  const terms = normalizeApplicationQuery(query).split(/\s+/).filter(Boolean);
  return applications.filter((app) => {
    const text = [app.applicationId, app.label, ...(app.searchTerms || [])].map(normalizeApplicationQuery).join("\n");
    return app.available !== false && terms.every((term) => text.includes(term));
  });
}

export function createApplicationLauncherState({ storage, storageKey, onError = () => {} }) {
  let saved = {};
  try { saved = JSON.parse(storage?.getItem(storageKey) || "{}"); }
  catch (error) { onError(error); }
  saved = saved && typeof saved === "object" ? saved : {};
  let initialized = saved.version === 2 && Array.isArray(saved.pinnedIds);
  let pinnedIds = ids(saved.pinnedIds);
  let directoryIds = ids(saved.directoryIds);
  let applications = [];
  const orderedApplications = () => {
    const rank = new Map(directoryIds.map((id, i) => [id, i]));
    return [...applications].sort((a, b) => rank.get(a.applicationId) - rank.get(b.applicationId));
  };
  const save = () => {
    try { storage?.setItem(storageKey, JSON.stringify({ version: 2, pinnedIds, directoryIds })); }
    catch (error) { onError(error); }
  };
  return {
    setApplications(next) {
      const known = new Set();
      applications = next.filter((app) => {
        if (!app?.applicationId || known.has(app.applicationId) || app.available === false) return false;
        known.add(app.applicationId);
        return true;
      });
      directoryIds = ids([...directoryIds, ...applications.map(app => app.applicationId)]);
      if (!initialized) {
        const hidden = new Set(ids(saved.hidden));
        pinnedIds = ids([...ids(saved.order), ...applications.filter((app) => app.defaultPinned !== false).map((app) => app.applicationId)]).filter((id) => !hidden.has(id));
        initialized = true;
        save();
      }
    },
    applications: orderedApplications,
    pinnedIds: () => [...pinnedIds],
    placeApplication(id, beforeId = null, { unpin = false } = {}) {
      if (!applications.some(app => app.applicationId === id) || id === beforeId) return false;
      const next = directoryIds.filter(entry => entry !== id), index = next.indexOf(beforeId);
      next.splice(index < 0 ? next.length : index, 0, id);
      const nextPins = unpin ? pinnedIds.filter(entry => entry !== id) : pinnedIds;
      if (next.every((entry, i) => entry === directoryIds[i]) && nextPins.length === pinnedIds.length) return false;
      directoryIds = next; pinnedIds = nextPins; save(); return true;
    },
    placePinned(id, beforeId = null) {
      if (!applications.some(app => app.applicationId === id) || id === beforeId) return false;
      const next = pinnedIds.filter(entry => entry !== id), index = next.indexOf(beforeId);
      next.splice(index < 0 ? next.length : index, 0, id);
      if (next.length === pinnedIds.length && next.every((entry, i) => entry === pinnedIds[i])) return false;
      pinnedIds = next; save(); return true;
    },
    setPinned(id, pinned) {
      if (!applications.some((app) => app.applicationId === id)) return;
      pinnedIds = pinned ? ids([...pinnedIds, id]) : pinnedIds.filter((entry) => entry !== id);
      save();
    },
    moveBefore(id, beforeId) {
      if (id === beforeId || !pinnedIds.includes(id)) return;
      const next = pinnedIds.filter((entry) => entry !== id);
      const index = next.indexOf(beforeId);
      next.splice(index < 0 ? next.length : index, 0, id);
      pinnedIds = next;
      save();
    },
  };
}
