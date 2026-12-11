import { useEffect, useState } from 'react';
import { eventAPI } from '../utils/api.js';

// Shared store: one fetch + one timer no matter how many components use the hook.
const POLL_MS = 3 * 60 * 1000;
const subscribers = new Set();
let state = { count: 0, isLoading: true, error: null };
let timer = null;

const publish = (next) => {
  state = { ...state, ...next };
  subscribers.forEach((fn) => fn(state));
};

const fetchCount = async () => {
  if (!localStorage.getItem('token')) {
    publish({ count: 0, isLoading: false, error: 'No authentication token found' });
    return;
  }
  try {
    const data = await eventAPI.getPendingParticipantsCount();
    publish({ count: data.count, isLoading: false, error: null });
  } catch (err) {
    console.error('Error fetching pending participants count:', err);
    publish({ count: 0, isLoading: false, error: 'Failed to fetch pending count' });
  }
};

const onVisible = () => {
  if (document.visibilityState === 'visible') fetchCount();
};

const start = () => {
  fetchCount();
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') fetchCount();
  }, POLL_MS);
  document.addEventListener('visibilitychange', onVisible);
};

const stop = () => {
  clearInterval(timer);
  timer = null;
  document.removeEventListener('visibilitychange', onVisible);
};

export const usePendingCount = () => {
  const [snapshot, setSnapshot] = useState(state);

  useEffect(() => {
    subscribers.add(setSnapshot);
    if (subscribers.size === 1) start();
    else setSnapshot(state);
    return () => {
      subscribers.delete(setSnapshot);
      if (subscribers.size === 0) stop();
    };
  }, []);

  return snapshot;
};
