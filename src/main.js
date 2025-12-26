import './style.css';
import * as Y from 'yjs';
import { WebrtcProvider } from 'y-webrtc';
import { IndexeddbPersistence } from 'y-indexeddb';

const SIGNALING = ['wss://signaling-server-yjs.onrender.com'];

// 1. IDENTITY
let myId = localStorage.getItem('my_user_id');
if (!myId) {
  myId = Math.random().toString(36).substr(2, 9);
  localStorage.setItem('my_user_id', myId);
}
let myName = localStorage.getItem('user_name') || "Anon";

// ==========================================
// 2. MY DATA (Posts + Interactions)
// ==========================================
const myDoc = new Y.Doc();
new IndexeddbPersistence(`smart-feed-${myId}`, myDoc);
new WebrtcProvider(`feed-${myId}`, myDoc, { signaling: SIGNALING });

const myPosts = myDoc.getArray('posts');
const myInteractions = myDoc.getMap('interactions'); // Key: PostID, Value: "like" or "seen"

// ==========================================
// 3. GLOBAL DIRECTORY
// ==========================================
const globalDoc = new Y.Doc();
new WebrtcProvider('global-directory-v3', globalDoc, { signaling: SIGNALING });
const onlineUsers = globalDoc.getMap('users');

setInterval(() => onlineUsers.set(myId, { name: myName, lastSeen: Date.now() }), 5000);

// ==========================================
// 4. THE SMART AGGREGATOR
// ==========================================
const connectedPeers = new Map();
const MAX_PEERS = 15;

onlineUsers.observe(() => {
  // Connect to random peers (Same as before)
  const allUsers = Array.from(onlineUsers.keys()).filter(id => id !== myId);
  const randomUsers = allUsers.sort(() => 0.5 - Math.random()).slice(0, MAX_PEERS);

  randomUsers.forEach(userId => {
    if (!connectedPeers.has(userId)) connectToUser(userId);
  });
});

function connectToUser(userId) {
  const remoteDoc = new Y.Doc();
  const provider = new WebrtcProvider(`feed-${userId}`, remoteDoc, { signaling: SIGNALING });

  const remotePosts = remoteDoc.getArray('posts');
  const remoteInteractions = remoteDoc.getMap('interactions'); // We also fetch their likes!

  // Store everything we need to calculate scores
  connectedPeers.set(userId, {
    posts: remotePosts,
    interactions: remoteInteractions
  });

  remotePosts.observe(renderSmartFeed);
  remoteInteractions.observe(renderSmartFeed); // Re-render if they like something
}

// ==========================================
// 5. THE ALGORITHM (Ranking & Filtering)
// ==========================================
function renderSmartFeed() {
  let allPosts = [];

  // Step A: Gather ALL likes from everyone I'm connected to
  // This creates a "Local Popularity" score
  const globalLikeCounts = {};

  connectedPeers.forEach(peer => {
    peer.interactions.forEach((action, postId) => {
      if (action === 'like') {
        globalLikeCounts[postId] = (globalLikeCounts[postId] || 0) + 1;
      }
    });
  });

  // Step B: Gather Posts
  // 1. Get my posts
  myPosts.forEach(p => allPosts.push({ ...p, isMine: true }));
  // 2. Get peer posts
  connectedPeers.forEach(peer => {
    peer.posts.forEach(p => allPosts.push({ ...p, isMine: false }));
  });

  // Step C: Apply The "Instagram Logic"
  const feedElement = document.getElementById('feed');
  feedElement.innerHTML = '';

  const processedPosts = allPosts
    .filter(post => {
      // FILTER 1: Hide posts I have already liked (Instagram style)
      if (myInteractions.has(post.id)) return false;
      return true;
    })
    .map(post => {
      // SCORE 1: Popularity (How many peers liked it?)
      const popularityScore = (globalLikeCounts[post.id] || 0) * 10;

      // SCORE 2: Freshness (Newer is better)
      // We penalize old posts slightly
      const hoursOld = (Date.now() - post.timestamp) / (1000 * 60 * 60);
      const freshnessScore = 100 - hoursOld;

      return { ...post, score: popularityScore + freshnessScore, likes: globalLikeCounts[post.id] || 0 };
    })
    .sort((a, b) => b.score - a.score); // HIGHEST SCORE FIRST

  // Step D: Render
  processedPosts.forEach(post => {
    const div = document.createElement('div');
    div.className = 'card';
    div.innerHTML = `
            ${post.image ? `<img src="${post.image}" style="width:100%; display:block; margin-bottom:10px;">` : ''}
            <div class="text-content">
                <strong style="color: #007aff">@${escapeHtml(post.who)}</strong>
                ${escapeHtml(post.text)}
            </div>
            <div class="meta">
                ❤️ ${post.likes} people liked this (in your circle)
            </div>
            <button class="like-btn" onclick="handleLike('${post.id}')">Like & Remove</button>
        `;

    // Attach event listener efficiently
    div.querySelector('.like-btn').addEventListener('click', () => handleLike(post.id));

    feedElement.appendChild(div);
  });
}

// ==========================================
// 6. ACTIONS
// ==========================================
// When I like a post, I write to MY database, not theirs.
window.handleLike = (postId) => {
  // 1. Mark as Liked in my DB
  myDoc.transact(() => {
    myInteractions.set(postId, 'like');
  });

  // 2. Re-run algorithm (The post will disappear immediately because of Filter 1)
  renderSmartFeed();
};


// Posting Logic (Standard)
document.getElementById('postBtn').addEventListener('click', () => {
  const text = document.getElementById('msgInput').value;
  if (!text) return;

  myDoc.transact(() => {
    myPosts.insert(0, [{
      id: myId + '-' + Date.now(), // Unique ID
      text: text,
      who: myName,
      timestamp: Date.now(),
      image: null
    }]);
  });
  document.getElementById('msgInput').value = "";
  renderSmartFeed();
});

function escapeHtml(text) {
  if (!text) return "";
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}