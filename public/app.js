/* relay. client
   Written in ES5 for older Safari, Firefox and Chrome.
   Uses XMLHttpRequest and callbacks; no Promises, fetch, arrow functions,
   template literals, classList, or modern DOM helpers. */

(function () {
  'use strict';

  var POLL_CHAT_MS = 4000;
  var POLL_LIST_MS = 5000;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var state = {
    user: null,
    epoch: 0,
    authMode: 'login',
    authBusy: false,
    screen: 'auth',

    conversations: [],
    convSignature: '',
    listInFlight: false,
    listPollTimer: null,
    listFailures: 0,

    activeConversation: null,
    chatToken: 0,
    chatReady: false,
    chatInFlight: false,
    chatPollTimer: null,
    chatFailures: 0,
    renderedIds: {},
    lastId: 0,
    firstId: 0,
    hasOlder: false,
    loadingOlder: false,
    sending: false,

    searchBusy: false,
    blockBusy: false,
    reportBusy: false,
    reportTarget: null,
    passwordBusy: false,
    logoutBusy: false,
    toastTimer: null
  };

  /* ------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------ */

  function $(id) {
    return document.getElementById(id);
  }

  function show(el, visible) {
    if (!el) return;
    if (visible) {
      el.removeAttribute('hidden');
      el.style.display = '';
    } else {
      el.setAttribute('hidden', 'hidden');
      el.style.display = 'none';
    }
  }

  function isVisible(el) {
    return !!el && el.getAttribute('hidden') === null;
  }

  function setText(el, text) {
    if (el) el.textContent = (text === null || text === undefined) ? '' : String(text);
  }

  function clearNode(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function hasClass(el, name) {
    return !!el && (' ' + el.className + ' ').indexOf(' ' + name + ' ') !== -1;
  }

  function addClass(el, name) {
    if (el && !hasClass(el, name)) el.className = (el.className ? el.className + ' ' : '') + name;
  }

  function removeClass(el, name) {
    if (!el) return;
    el.className = (' ' + el.className + ' ').replace(' ' + name + ' ', ' ').replace(/^\s+|\s+$/g, '');
  }

  function on(el, type, handler) {
    if (!el) return;
    if (el.addEventListener) el.addEventListener(type, handler, false);
    else if (el.attachEvent) el.attachEvent('on' + type, handler);
  }

  function stopEvent(e) {
    if (!e) return false;
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    if (window.event) {
      window.event.returnValue = false;
      window.event.cancelBubble = true;
    }
    return false;
  }

  function eventTarget(e) {
    if (!e) return null;
    return e.target || e.srcElement || null;
  }

  function trimStr(value) {
    return String(value === null || value === undefined ? '' : value).replace(/^\s+|\s+$/g, '');
  }

  function pageHidden() {
    if (typeof document.hidden === 'boolean') return document.hidden;
    if (typeof document.webkitHidden === 'boolean') return document.webkitHidden;
    return false;
  }

  function isOffline() {
    return typeof navigator.onLine === 'boolean' && navigator.onLine === false;
  }

  function initialOf(username) {
    var text = String(username || '?').replace(/^[^A-Za-z0-9_]+/, '');
    var first = text.charAt(0).toUpperCase();
    return first || '?';
  }

  function toast(message) {
    if (!message) return;
    setText($('toast-text'), message);
    show($('toast'), true);
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      state.toastTimer = null;
      show($('toast'), false);
    }, 3200);
  }

  function setNotice(el, message, type, visible) {
    if (!el) return;
    el.className = 'notice' + (type ? ' ' + type : '');
    if (!visible || !message) {
      setText(el, '');
      show(el, false);
      return;
    }
    setText(el, message);
    show(el, true);
  }

  /* ------------------------------------------------------------
     Dates: manual formatting, with an ISO fallback parser for old Safari
     ------------------------------------------------------------ */

  function pad2(number) {
    return number < 10 ? '0' + number : String(number);
  }

  function parseDate(value) {
    if (!value) return null;

    var date = new Date(value);
    if (!isNaN(date.getTime())) return date;

    var text = String(value);
    var match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
    if (!match) return null;

    var ms = match[7] ? parseInt((match[7] + '000').slice(0, 3), 10) : 0;
    var utc = Date.UTC(
      parseInt(match[1], 10),
      parseInt(match[2], 10) - 1,
      parseInt(match[3], 10),
      parseInt(match[4], 10),
      parseInt(match[5], 10),
      parseInt(match[6], 10),
      ms
    );

    if (match[8] && match[8] !== 'Z') {
      var sign = match[8].charAt(0) === '-' ? -1 : 1;
      var zone = match[8].replace(':', '');
      var hours = parseInt(zone.slice(1, 3), 10);
      var minutes = parseInt(zone.slice(3, 5), 10);
      utc -= sign * (hours * 60 + minutes) * 60000;
    }

    date = new Date(utc);
    return isNaN(date.getTime()) ? null : date;
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
  }

  function clockOf(date) {
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  }

  function yesterdayOf(now) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  }

  function formatListTime(value) {
    var date = parseDate(value);
    if (!date) return '';

    var now = new Date();
    if (sameDay(date, now)) return clockOf(date);
    if (sameDay(date, yesterdayOf(now))) return 'Yesterday';

    var text = date.getDate() + ' ' + MONTHS[date.getMonth()];
    if (date.getFullYear() !== now.getFullYear()) text += ' ' + date.getFullYear();
    return text;
  }

  function formatMessageTime(value) {
    var date = parseDate(value);
    if (!date) return '';

    var now = new Date();
    if (sameDay(date, now)) return clockOf(date);
    if (sameDay(date, yesterdayOf(now))) return 'Yesterday, ' + clockOf(date);

    var text = date.getDate() + ' ' + MONTHS[date.getMonth()];
    if (date.getFullYear() !== now.getFullYear()) text += ' ' + date.getFullYear();
    return text + ', ' + clockOf(date);
  }

  /* ------------------------------------------------------------
     API helper: XHR + callbacks
     ------------------------------------------------------------ */

  function api(method, path, body, callback) {
    var xhr = new XMLHttpRequest();
    var done = false;

    function finish(error, data) {
      if (done) return;
      done = true;

      if (error && error.status === 401 && state.user &&
          path !== '/api/auth/login' &&
          path !== '/api/auth/password' &&
          path !== '/api/auth/session') {
        resetToAuth('Your session ended. Please log in again.');
      }

      if (callback) callback(error, data || {});
    }

    xhr.open(method, path, true);
    xhr.setRequestHeader('Accept', 'application/json');

    if (method !== 'GET' && method !== 'HEAD') {
      xhr.setRequestHeader('X-Requested-With', 'relay');
    }
    if (body !== null && typeof body !== 'undefined') {
      xhr.setRequestHeader('Content-Type', 'application/json');
    }

    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4 || done) return;

      var data = null;
      if (xhr.responseText) {
        try {
          data = JSON.parse(xhr.responseText);
        } catch (ignore) {
          data = null;
        }
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        finish(null, data || {});
        return;
      }

      var message;
      if (data && data.error) message = data.error;
      else if (xhr.status === 0) message = 'Network error. Check your connection.';
      else message = 'Something went wrong. Please try again.';

      finish({
        status: xhr.status,
        message: message,
        code: data && data.code
      }, data || {});
    };

    xhr.onerror = function () {
      finish({ status: 0, message: 'Network error. Check your connection.' }, {});
    };

    try {
      xhr.send(body !== null && typeof body !== 'undefined' ? JSON.stringify(body) : null);
    } catch (error) {
      finish({ status: 0, message: 'Could not send the request.' }, {});
    }
  }

  /* ------------------------------------------------------------
     Screens and session
     ------------------------------------------------------------ */

  function hideChatMenu() {
    show($('chat-menu'), false);
    if ($('chat-more')) $('chat-more').setAttribute('aria-expanded', 'false');
  }

  function toggleChatMenu() {
    var menu = $('chat-menu');
    var open = !isVisible(menu);
    show(menu, open);
    $('chat-more').setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function showScreen(name) {
    state.screen = name;

    show($('screen-auth'), name === 'auth');
    show($('screen-home'), name === 'home');
    show($('screen-chat'), name === 'chat');
    show($('screen-settings'), name === 'settings');

    stopListPoll();
    stopChatPoll();
    hideChatMenu();

    if (name !== 'settings') show($('overlay'), false);
    if (name === 'chat') layoutChat();

    try {
      window.scrollTo(0, 0);
    } catch (ignore) {}
  }

  function resetChatState() {
    stopChatPoll();
    state.chatToken += 1;
    state.activeConversation = null;
    state.chatReady = false;
    state.chatInFlight = false;
    state.chatFailures = 0;
    state.renderedIds = {};
    state.lastId = 0;
    state.firstId = 0;
    state.hasOlder = false;
    state.loadingOlder = false;
    state.sending = false;
    state.searchBusy = false;
    state.blockBusy = false;
    hideChatMenu();
  }

  function setAuthMode(mode) {
    state.authMode = mode === 'register' ? 'register' : 'login';
    var isRegister = state.authMode === 'register';

    setText($('auth-title'), isRegister ? 'Create your account.' : 'Welcome back.');
    setText($('auth-submit'), isRegister ? 'Create account' : 'Log in');
    setText($('auth-switch'), isRegister ? 'I already have an account' : 'Create an account');
    $('auth-switch').setAttribute('href', isRegister ? '#login' : '#register');
    show($('auth-hint'), isRegister);

    if (isRegister) {
      $('auth-password').setAttribute('placeholder', 'Password (8+ characters)');
      $('auth-password').setAttribute('autocomplete', 'new-password');
    } else {
      $('auth-password').setAttribute('placeholder', 'Password');
      $('auth-password').setAttribute('autocomplete', 'current-password');
    }

    setNotice($('auth-error'), '', 'error', false);
  }

  function resetToAuth(message) {
    state.epoch += 1;
    resetChatState();
    stopListPoll();
    state.user = null;
    state.conversations = [];
    state.convSignature = '';
    state.listFailures = 0;
    state.listInFlight = false;
    state.authBusy = false;
    state.passwordBusy = false;
    state.logoutBusy = false;
    state.searchBusy = false;
    state.reportBusy = false;
    state.reportTarget = null;

    $('auth-submit').disabled = false;
    $('auth-password').value = '';
    $('pw-current').value = '';
    $('pw-new').value = '';
    $('logout-btn').disabled = false;
    setText($('logout-btn'), 'Log out');
    $('pw-submit').disabled = false;
    setText($('pw-submit'), 'Update password');
    $('search-btn').disabled = false;
    setText($('search-btn'), 'Search');
    clearNode($('search-result'));
    show($('search-result'), false);
    $('search-input').value = '';
    clearNode($('conv-list'));
    show($('conv-loading'), false);
    show($('conv-empty'), false);
    setNotice($('conv-error'), '', 'error', false);
    setNotice($('pw-notice'), '', 'ok', false);

    show($('overlay'), false);
    showScreen('auth');
    setAuthMode('login');
    if (message) setNotice($('auth-error'), message, 'error', true);
  }

  function enterApp(user) {
    state.epoch += 1;
    resetChatState();
    stopListPoll();
    state.user = { username: user.username };
    state.authBusy = false;
    state.listInFlight = false;
    state.listFailures = 0;
    state.conversations = [];
    state.convSignature = '';

    setText($('home-user'), '@' + user.username);
    setText($('settings-username'), '@' + user.username);
    clearNode($('conv-list'));
    show($('conv-empty'), false);
    show($('conv-loading'), false);
    setNotice($('conv-error'), '', 'error', false);
    $('search-input').value = '';
    clearNode($('search-result'));
    show($('search-result'), false);

    showScreen('home');
    loadConversations(true);
  }

  /* ------------------------------------------------------------
     Auth
     ------------------------------------------------------------ */

  function handleAuthSwitch(e) {
    stopEvent(e);
    if (state.authBusy) return;
    setAuthMode(state.authMode === 'login' ? 'register' : 'login');
    $('auth-password').value = '';
    if (!('ontouchstart' in window)) $('auth-password').focus();
  }

  function handleAuthSubmit(e) {
    stopEvent(e);
    if (state.authBusy) return;

    var username = trimStr($('auth-username').value);
    var password = $('auth-password').value;
    var isRegister = state.authMode === 'register';

    setNotice($('auth-error'), '', 'error', false);

    if (!username) {
      setNotice($('auth-error'), 'Enter a username.', 'error', true);
      $('auth-username').focus();
      return;
    }
    if (!password) {
      setNotice($('auth-error'), 'Enter your password.', 'error', true);
      $('auth-password').focus();
      return;
    }
    if (isRegister) {
      if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
        setNotice($('auth-error'), 'Username must be 3-20 characters using letters, numbers and underscores.', 'error', true);
        $('auth-username').focus();
        return;
      }
      if (password.length < 8) {
        setNotice($('auth-error'), 'Password must be at least 8 characters.', 'error', true);
        $('auth-password').focus();
        return;
      }
    }

    var button = $('auth-submit');
    state.authBusy = true;
    button.disabled = true;
    setText(button, isRegister ? 'Creating account...' : 'Logging in...');

    api(
      'POST',
      isRegister ? '/api/auth/register' : '/api/auth/login',
      { username: username, password: password },
      function (error, data) {
        state.authBusy = false;
        button.disabled = false;
        setText(button, state.authMode === 'register' ? 'Create account' : 'Log in');

        if (error) {
          setNotice($('auth-error'), error.message, 'error', true);
          return;
        }

        $('auth-username').value = '';
        $('auth-password').value = '';
        $('auth-error').className = 'notice error';
        show($('auth-error'), false);
        enterApp(data.user);
      }
    );
  }

  /* ------------------------------------------------------------
     Conversation list (home)
     ------------------------------------------------------------ */

  function stopListPoll() {
    if (state.listPollTimer) {
      clearTimeout(state.listPollTimer);
      state.listPollTimer = null;
    }
  }

  function scheduleListPoll() {
    stopListPoll();
    if (state.screen !== 'home' || !state.user) return;

    var delay = POLL_LIST_MS;
    if (state.listFailures > 0) {
      delay = Math.min(30000, POLL_LIST_MS * Math.pow(2, Math.min(state.listFailures - 1, 3)));
    }

    state.listPollTimer = setTimeout(function () {
      state.listPollTimer = null;
      if (state.screen !== 'home' || pageHidden() || isOffline() || state.listInFlight) return;
      loadConversations(false);
    }, delay);
  }

  function loadConversations(showLoading) {
    if (!state.user || state.listInFlight) return;

    state.listInFlight = true;
    var epoch = state.epoch;

    if (showLoading) {
      show($('conv-loading'), true);
      show($('conv-empty'), false);
      setNotice($('conv-error'), '', 'error', false);
    }

    api('GET', '/api/conversations', null, function (error, data) {
      if (epoch !== state.epoch) return;

      state.listInFlight = false;

      if (error) {
        state.listFailures += 1;
        if (showLoading) show($('conv-loading'), false);
        if (state.screen === 'home') {
          setNotice(
            $('conv-error'),
            state.conversations.length ? 'Connection lost. Retrying...' : error.message,
            'error',
            true
          );
          scheduleListPoll();
        }
        return;
      }

      state.listFailures = 0;
      setNotice($('conv-error'), '', 'error', false);
      show($('conv-loading'), false);

      var conversations = data.conversations || [];
      var signature = JSON.stringify(conversations);
      state.conversations = conversations;

      if (signature !== state.convSignature) {
        state.convSignature = signature;
        renderConversations(conversations);
      }

      if (state.screen === 'home') scheduleListPoll();
    });
  }

  function renderConversations(conversations) {
    var list = $('conv-list');
    clearNode(list);

    if (!conversations.length) {
      show($('conv-empty'), true);
      return;
    }
    show($('conv-empty'), false);

    function addConversation(conv) {
      var item = document.createElement('li');
      item.className = 'conv-item';

      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'conv-link';

      var avatar = document.createElement('span');
      avatar.className = 'avatar';
      setText(avatar, initialOf(conv.username));

      var name = document.createElement('span');
      name.className = 'conv-name';
      setText(name, conv.username);

      var preview = document.createElement('span');
      preview.className = 'conv-preview';
      var previewText;

      if (conv.blockedByMe) {
        previewText = 'You blocked this user';
        addClass(preview, 'unavailable');
      } else if (conv.blockedByOther) {
        previewText = 'Conversation unavailable';
        addClass(preview, 'unavailable');
      } else if (conv.lastMessage) {
        previewText = (conv.lastFromMe ? 'You: ' : '') + String(conv.lastMessage).replace(/\s+/g, ' ');
        if (conv.unreadCount > 0) addClass(preview, 'unread');
      } else {
        previewText = 'No messages yet';
        addClass(preview, 'unavailable');
      }
      setText(preview, previewText);

      button.appendChild(avatar);
      button.appendChild(name);
      button.appendChild(preview);

      if (conv.lastMessageAt) {
        var time = document.createElement('span');
        time.className = 'conv-time';
        setText(time, formatListTime(conv.lastMessageAt));
        button.appendChild(time);
      }

      if (conv.unreadCount > 0) {
        var badge = document.createElement('span');
        badge.className = 'unread-badge';
        setText(badge, conv.unreadCount > 99 ? '99+' : String(conv.unreadCount));
        button.appendChild(badge);
      }

      on(button, 'click', function () {
        openConversation(conv);
      });

      item.appendChild(button);
      list.appendChild(item);
    }

    for (var i = 0; i < conversations.length; i += 1) {
      addConversation(conversations[i]);
    }
  }

  function goHome() {
    resetChatState();
    showScreen('home');
    if (state.user) loadConversations(true);
  }

  /* ------------------------------------------------------------
     Search
     ------------------------------------------------------------ */

  function searchMessage(text, isError) {
    var p = document.createElement('p');
    p.className = 'search-message' + (isError ? ' error' : '');
    setText(p, text);
    return p;
  }

  function clearSearchError(box) {
    var nodes = box.getElementsByTagName('p');
    for (var i = nodes.length - 1; i >= 0; i -= 1) {
      if (hasClass(nodes[i], 'search-error')) box.removeChild(nodes[i]);
    }
  }

  function setSearchError(box, message) {
    clearSearchError(box);
    if (!message) return;
    var p = document.createElement('p');
    p.className = 'search-message error search-error';
    setText(p, message);
    box.appendChild(p);
  }

  function buildResult(user) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'result-row';

    var avatar = document.createElement('span');
    avatar.className = 'result-avatar';
    setText(avatar, initialOf(user.username));

    var name = document.createElement('span');
    name.className = 'result-name';
    setText(name, user.username);

    var sub = document.createElement('span');
    sub.className = 'result-sub';
    setText(sub, user.blockedByMe ? 'Blocked. Unblock in Settings to message.' : 'Start a conversation');

    button.appendChild(avatar);
    button.appendChild(name);
    button.appendChild(sub);

    if (user.blockedByMe) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
      return button;
    }

    var arrow = document.createElement('span');
    arrow.className = 'result-arrow';
    setText(arrow, '\u2192');
    button.appendChild(arrow);

    var box = $('search-result');
    on(button, 'click', function () {
      startConversation(user, button, box);
    });

    return button;
  }

  function doSearch(e) {
    if (e) stopEvent(e);
    if (!state.user || state.searchBusy) return;

    var input = $('search-input');
    var username = trimStr(input.value).replace(/^@+/, '');
    var box = $('search-result');

    clearNode(box);
    show(box, true);

    if (!username) {
      box.appendChild(searchMessage('Enter a username.', true));
      input.focus();
      return;
    }

    state.searchBusy = true;
    var button = $('search-btn');
    var epoch = state.epoch;
    button.disabled = true;
    setText(button, '...');

    api('GET', '/api/users/search?username=' + encodeURIComponent(username), null, function (error, data) {
      if (epoch !== state.epoch) return;

      state.searchBusy = false;
      button.disabled = false;
      setText(button, 'Search');

      if (state.screen !== 'home') return;

      clearNode(box);
      show(box, true);

      if (error) {
        box.appendChild(searchMessage(error.message, true));
        return;
      }
      if (data.self) {
        box.appendChild(searchMessage("That's you. Search for someone else.", false));
        return;
      }
      if (!data.user) {
        box.appendChild(searchMessage('No user found with that exact username.', false));
        return;
      }

      box.appendChild(buildResult(data.user));
    });
  }

  function startConversation(user, button, box) {
    if (state.searchBusy) return;

    state.searchBusy = true;
    button.disabled = true;
    setSearchError(box, '');

    var epoch = state.epoch;

    api('POST', '/api/conversations', { username: user.username }, function (error, data) {
      if (epoch !== state.epoch) return;

      state.searchBusy = false;

      if (error) {
        button.disabled = false;
        setSearchError(box, error.message);
        return;
      }

      $('search-input').value = '';
      clearNode(box);
      show(box, false);
      openConversation(data.conversation);
    });
  }

  /* ------------------------------------------------------------
     Chat
     ------------------------------------------------------------ */

  function stopChatPoll() {
    if (state.chatPollTimer) {
      clearTimeout(state.chatPollTimer);
      state.chatPollTimer = null;
    }
  }

  function backoffDelay() {
    var exponent = Math.min(Math.max(state.chatFailures - 1, 0), 3);
    return Math.min(30000, POLL_CHAT_MS * Math.pow(2, exponent));
  }

  function scheduleChatPoll(delay) {
    stopChatPoll();
    if (state.screen !== 'chat' || !state.activeConversation) return;

    var wait = typeof delay === 'number' ? delay : POLL_CHAT_MS;

    state.chatPollTimer = setTimeout(function () {
      state.chatPollTimer = null;
      triggerChatCheck();
    }, wait);
  }

  function triggerChatCheck() {
    if (state.screen !== 'chat' || !state.activeConversation) return;
    if (pageHidden() || isOffline() || state.chatInFlight) return;

    if (!state.chatReady) loadInitialMessages();
    else pollChat();
  }

  function layoutChat() {
    if (state.screen !== 'chat' || !state.activeConversation) return;
    var el = $('chat-messages');
    if (!el) return;

    var viewport = window.innerHeight || document.documentElement.clientHeight || 600;
    var extra = 0;
    if (isVisible($('chat-banner'))) extra += 44;
    if (hasClass($('chat-status'), 'on')) extra += 20;

    var height = viewport - 180 - extra;
    if (height < 160) height = 160;
    if (height > 640) height = 640;
    el.style.height = height + 'px';
  }

  function setChatStatus(message) {
    var el = $('chat-status');
    if (message) {
      setText(el, message);
      addClass(el, 'on');
    } else {
      setText(el, '');
      removeClass(el, 'on');
    }
    layoutChat();
  }

  function updateChatBlockState(blockedByMe, blockedByOther) {
    if (!state.activeConversation) return;

    state.activeConversation.blockedByMe = !!blockedByMe;
    state.activeConversation.blockedByOther = !!blockedByOther;

    var blocked = state.activeConversation.blockedByMe || state.activeConversation.blockedByOther;
    var input = $('chat-input');
    var banner = $('chat-banner');

    input.disabled = blocked;
    $('chat-send').disabled = blocked || state.sending;
    input.setAttribute('placeholder', blocked ? 'Messaging unavailable' : 'Write a message...');
    setText($('chat-block'), state.activeConversation.blockedByMe ? 'Unblock user' : 'Block user');

    if (state.activeConversation.blockedByMe) {
      setText(banner, 'You blocked this user. Unblock them in Settings to send messages.');
      show(banner, true);
    } else if (state.activeConversation.blockedByOther) {
      setText(banner, 'This user cannot receive messages right now.');
      show(banner, true);
    } else {
      show(banner, false);
      setText(banner, '');
    }

    layoutChat();
  }

  function buildMessageNode(message) {
    var wrap = document.createElement('div');
    wrap.className = 'msg ' + (message.mine ? 'msg-me' : 'msg-them');
    wrap.setAttribute('data-id', String(message.id));

    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    setText(bubble, message.body);

    var time = document.createElement('div');
    time.className = 'msg-time';
    setText(time, formatMessageTime(message.createdAt));

    wrap.appendChild(bubble);
    wrap.appendChild(time);
    return wrap;
  }

  function removeOlderButton() {
    var old = $('load-older-btn');
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }

  function renderOlderButton() {
    removeOlderButton();
    if (!state.hasOlder || !state.firstId) return;

    var list = $('chat-messages');
    var button = document.createElement('button');
    button.type = 'button';
    button.id = 'load-older-btn';
    button.className = 'load-older';
    setText(button, 'Load older messages');
    on(button, 'click', loadOlderMessages);
    list.insertBefore(button, list.firstChild);
  }

  function scrollToBottom() {
    var list = $('chat-messages');
    list.scrollTop = list.scrollHeight;
  }

  function markRead(upToId) {
    if (!state.activeConversation || !upToId) return;
    var conversationId = state.activeConversation.id;
    api(
      'POST',
      '/api/conversations/' + encodeURIComponent(conversationId) + '/read',
      { upToId: String(upToId) },
      function () {
        // A failed read receipt is harmless: the next incoming poll retries it.
      }
    );
  }

  function openConversation(conversation) {
    resetChatState();

    state.activeConversation = {
      id: String(conversation.id),
      username: conversation.username,
      blockedByMe: !!conversation.blockedByMe,
      blockedByOther: !!conversation.blockedByOther
    };

    clearNode($('chat-messages'));
    setText($('chat-name'), conversation.username);
    setText($('chat-status'), '');
    removeClass($('chat-status'), 'on');
    show($('chat-banner'), false);
    show($('overlay'), false);
    $('chat-input').value = '';

    updateChatBlockState(state.activeConversation.blockedByMe, state.activeConversation.blockedByOther);
    showScreen('chat');
    loadInitialMessages();
  }

  function loadInitialMessages() {
    if (!state.activeConversation || state.chatInFlight) return;

    var token = state.chatToken;
    var conversation = state.activeConversation;
    state.chatInFlight = true;
    setChatStatus('Loading messages...');

    api(
      'GET',
      '/api/conversations/' + encodeURIComponent(conversation.id) + '/messages?limit=30',
      null,
      function (error, data) {
        if (token !== state.chatToken) return;
        state.chatInFlight = false;

        if (error) {
          state.chatFailures += 1;
          if (error.status === 404) {
            state.chatReady = false;
            setChatStatus('This conversation is not available.');
            return;
          }
          setChatStatus('Could not load messages. Retrying...');
          scheduleChatPoll(backoffDelay());
          return;
        }

        state.chatFailures = 0;
        var list = $('chat-messages');
        var messages = data.messages || [];

        clearNode(list);
        removeOlderButton();
        state.renderedIds = {};
        state.lastId = 0;
        state.firstId = 0;
        state.hasOlder = !!data.hasMore && messages.length > 0;

        var hasIncoming = false;
        for (var i = 0; i < messages.length; i += 1) {
          var message = messages[i];
          var id = String(message.id);
          state.renderedIds[id] = true;
          list.appendChild(buildMessageNode(message));
          if (!message.mine) hasIncoming = true;
        }

        if (messages.length) {
          state.firstId = String(messages[0].id);
          state.lastId = String(messages[messages.length - 1].id);
        }

        state.chatReady = true;
        if (state.hasOlder) renderOlderButton();
        setChatStatus('');
        updateChatBlockState(data.blockedByMe, data.blockedByOther);
        scrollToBottom();

        if (hasIncoming && state.lastId) markRead(state.lastId);
        scheduleChatPoll(POLL_CHAT_MS);
      }
    );
  }

  function pollChat() {
    if (!state.activeConversation || state.chatInFlight || !state.chatReady) return;

    var token = state.chatToken;
    var conversation = state.activeConversation;
    state.chatInFlight = true;

    api(
      'GET',
      '/api/conversations/' + encodeURIComponent(conversation.id) +
        '/messages?after=' + encodeURIComponent(String(state.lastId)) + '&limit=100',
      null,
      function (error, data) {
        if (token !== state.chatToken) return;
        state.chatInFlight = false;

        if (error) {
          state.chatFailures += 1;
          if (error.status === 404) {
            setChatStatus('This conversation is not available.');
            return;
          }
          setChatStatus('Connection lost. Retrying...');
          scheduleChatPoll(backoffDelay());
          return;
        }

        state.chatFailures = 0;

        var list = $('chat-messages');
        var nearBottom = (list.scrollHeight - list.scrollTop - list.clientHeight) < 70;
        var wasEmpty = !state.lastId;
        var messages = data.messages || [];
        var added = 0;
        var hasIncoming = false;
        var lastWasMine = false;

        for (var i = 0; i < messages.length; i += 1) {
          var message = messages[i];
          var id = String(message.id);
          state.lastId = id;
          lastWasMine = !!message.mine;

          if (state.renderedIds[id]) continue;
          state.renderedIds[id] = true;
          list.appendChild(buildMessageNode(message));
          added += 1;
          if (!message.mine) hasIncoming = true;
        }

        setChatStatus('');
        updateChatBlockState(data.blockedByMe, data.blockedByOther);

        if (added > 0) {
          if (nearBottom || wasEmpty || lastWasMine) scrollToBottom();
          if (hasIncoming && state.lastId) markRead(state.lastId);
        }

        if (data.hasMore) scheduleChatPoll(100);
        else scheduleChatPoll(POLL_CHAT_MS);
      }
    );
  }

  function loadOlderMessages() {
    if (!state.activeConversation || state.loadingOlder || !state.hasOlder || !state.firstId) return;

    var token = state.chatToken;
    var conversation = state.activeConversation;
    var button = $('load-older-btn');

    state.loadingOlder = true;
    if (button) {
      button.disabled = true;
      setText(button, 'Loading older messages...');
    }

    api(
      'GET',
      '/api/conversations/' + encodeURIComponent(conversation.id) +
        '/messages?before=' + encodeURIComponent(String(state.firstId)) + '&limit=30',
      null,
      function (error, data) {
        if (token !== state.chatToken) return;

        state.loadingOlder = false;
        button = $('load-older-btn');

        if (error) {
          if (button) {
            button.disabled = false;
            setText(button, 'Could not load older messages. Tap to retry.');
          }
          return;
        }

        var list = $('chat-messages');
        var messages = data.messages || [];
        var oldButton = $('load-older-btn');
        var anchor = oldButton ? oldButton.nextSibling : list.firstChild;
        var oldTop = anchor ? anchor.getBoundingClientRect().top : 0;

        removeOlderButton();

        for (var i = 0; i < messages.length; i += 1) {
          var message = messages[i];
          var id = String(message.id);
          if (state.renderedIds[id]) continue;
          state.renderedIds[id] = true;
          var node = buildMessageNode(message);
          if (anchor) list.insertBefore(node, anchor);
          else list.appendChild(node);
        }

        if (messages.length) state.firstId = String(messages[0].id);
        state.hasOlder = !!data.hasMore && messages.length > 0;
        if (state.hasOlder) renderOlderButton();

        if (anchor) {
          var shift = anchor.getBoundingClientRect().top - oldTop;
          list.scrollTop += shift;
        }
      }
    );
  }

  function handleSend(e) {
    if (e) stopEvent(e);
    if (!state.activeConversation || state.sending) return;
    if (state.activeConversation.blockedByMe || state.activeConversation.blockedByOther) return;

    var input = $('chat-input');
    var text = trimStr(input.value);

    if (!text) {
      input.focus();
      return;
    }
    if (text.length > 2000) {
      setChatStatus('Messages can be up to 2,000 characters.');
      return;
    }

    var token = state.chatToken;
    var conversationId = state.activeConversation.id;
    state.sending = true;
    $('chat-send').disabled = true;

    api(
      'POST',
      '/api/conversations/' + encodeURIComponent(conversationId) + '/messages',
      { body: text },
      function (error, data) {
        if (token !== state.chatToken) return;

        state.sending = false;

        if (error) {
          $('chat-send').disabled = false;

          if (error.code === 'BLOCKED_BY_YOU') {
            updateChatBlockState(true, state.activeConversation.blockedByOther);
            setChatStatus('Unblock this user to send messages.');
          } else if (error.code === 'BLOCKED_BY_OTHER') {
            updateChatBlockState(state.activeConversation.blockedByMe, true);
            setChatStatus('This user cannot receive messages right now.');
          } else {
            setChatStatus(error.message || 'Message not sent. Please try again.');
          }
          return;
        }

        input.value = '';
        $('chat-send').disabled = !!(state.activeConversation.blockedByMe || state.activeConversation.blockedByOther);

        var message = data.message;
        if (message && !state.renderedIds[String(message.id)]) {
          state.renderedIds[String(message.id)] = true;
          $('chat-messages').appendChild(buildMessageNode(message));
        }

        setChatStatus('');
        scrollToBottom();
        if (!('ontouchstart' in window)) input.focus();
      }
    );
  }

  function toggleBlock() {
    if (!state.activeConversation || state.blockBusy) return;

    hideChatMenu();

    var conversation = state.activeConversation;
    var action = conversation.blockedByMe ? 'unblock' : 'block';
    var token = state.chatToken;
    state.blockBusy = true;

    api('POST', '/api/users/block', { username: conversation.username, action: action }, function (error) {
      state.blockBusy = false;
      if (token !== state.chatToken) return;

      if (error) {
        setChatStatus(error.message);
        return;
      }

      if (action === 'block') {
        updateChatBlockState(true, conversation.blockedByOther);
        setChatStatus('');
        toast('User blocked.');
      } else {
        updateChatBlockState(false, conversation.blockedByOther);
        setChatStatus('');
        toast('User unblocked.');
      }
    });
  }

  function openReportDialog() {
    if (!state.activeConversation) return;

    hideChatMenu();
    state.reportTarget = state.activeConversation.username;

    setText($('report-context'), 'Reporting @' + state.reportTarget);
    setNotice($('report-error'), '', 'error', false);
    $('report-details').value = '';
    $('report-reason').value = 'spam';
    show($('overlay'), true);
  }

  function closeReportDialog() {
    state.reportTarget = null;
    show($('overlay'), false);
  }

  function submitReport(e) {
    stopEvent(e);
    if (state.reportBusy || !state.reportTarget) return;

    var reason = $('report-reason').value;
    var details = trimStr($('report-details').value);

    if (details.length > 500) {
      setNotice($('report-error'), 'Report details must be 500 characters or fewer.', 'error', true);
      return;
    }

    var target = state.reportTarget;
    var epoch = state.epoch;
    var button = $('report-submit');

    state.reportBusy = true;
    button.disabled = true;
    setText(button, 'Sending...');
    setNotice($('report-error'), '', 'error', false);

    api('POST', '/api/users/report', { username: target, reason: reason, details: details }, function (error, data) {
      if (epoch !== state.epoch) return;

      state.reportBusy = false;
      button.disabled = false;
      setText(button, 'Send report');

      if (error) {
        setNotice($('report-error'), error.message, 'error', true);
        return;
      }

      closeReportDialog();
      toast(data.message || 'Report sent. Thank you.');
    });
  }

  /* ------------------------------------------------------------
     Settings
     ------------------------------------------------------------ */

  function openSettings() {
    if (!state.user) return;

    showScreen('settings');
    setText($('settings-username'), '@' + state.user.username);
    setNotice($('pw-notice'), '', 'ok', false);
    $('pw-current').value = '';
    $('pw-new').value = '';
    loadBlockedUsers();
  }

  function loadBlockedUsers() {
    if (!state.user) return;

    var epoch = state.epoch;
    var list = $('blocked-list');

    clearNode(list);
    show($('blocked-empty'), false);
    show($('blocked-loading'), true);

    api('GET', '/api/users/block', null, function (error, data) {
      if (epoch !== state.epoch || state.screen !== 'settings') return;

      show($('blocked-loading'), false);

      if (error) {
        setText($('blocked-empty'), error.message || 'Could not load blocked users.');
        show($('blocked-empty'), true);
        return;
      }

      renderBlockedUsers(data.blocked || []);
    });
  }

  function renderBlockedUsers(blocked) {
    var list = $('blocked-list');
    clearNode(list);

    if (!blocked.length) {
      setText($('blocked-empty'), 'You have not blocked anyone.');
      show($('blocked-empty'), true);
      return;
    }

    show($('blocked-empty'), false);

    function addBlocked(username) {
      var item = document.createElement('li');
      item.className = 'blocked-item';

      var name = document.createElement('span');
      name.className = 'blocked-name';
      setText(name, '@' + username);

      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn-secondary blocked-unblock';
      setText(button, 'Unblock');

      on(button, 'click', function () {
        unblockUser(username, button);
      });

      item.appendChild(name);
      item.appendChild(button);
      list.appendChild(item);
    }

    for (var i = 0; i < blocked.length; i += 1) {
      addBlocked(blocked[i].username);
    }
  }

  function unblockUser(username, button) {
    if (button.disabled) return;

    var epoch = state.epoch;
    button.disabled = true;
    setText(button, '...');

    api('POST', '/api/users/block', { username: username, action: 'unblock' }, function (error) {
      if (epoch !== state.epoch) return;

      if (error) {
        button.disabled = false;
        setText(button, 'Unblock');
        toast(error.message);
        return;
      }

      toast('User unblocked.');
      if (state.screen === 'settings') loadBlockedUsers();
    });
  }

  function submitPassword(e) {
    stopEvent(e);
    if (state.passwordBusy) return;

    var current = $('pw-current').value;
    var next = $('pw-new').value;

    if (!current) {
      setNotice($('pw-notice'), 'Enter your current password.', 'error', true);
      $('pw-current').focus();
      return;
    }
    if (next.length < 8) {
      setNotice($('pw-notice'), 'Password must be at least 8 characters.', 'error', true);
      $('pw-new').focus();
      return;
    }
    if (next.length > 128) {
      setNotice($('pw-notice'), 'Password must be 128 characters or fewer.', 'error', true);
      return;
    }

    state.passwordBusy = true;
    var button = $('pw-submit');
    var epoch = state.epoch;
    button.disabled = true;
    setText(button, 'Updating...');
    setNotice($('pw-notice'), '', 'ok', false);

    api('POST', '/api/auth/password', { currentPassword: current, newPassword: next }, function (error, data) {
      if (epoch !== state.epoch) return;

      state.passwordBusy = false;
      button.disabled = false;
      setText(button, 'Update password');

      if (error) {
        setNotice($('pw-notice'), error.message, 'error', true);
        return;
      }

      $('pw-current').value = '';
      $('pw-new').value = '';
      setNotice($('pw-notice'), data.message || 'Password updated.', 'ok', true);
    });
  }

  function doLogout() {
    if (state.logoutBusy) return;

    state.logoutBusy = true;
    var button = $('logout-btn');
    var epoch = state.epoch;
    button.disabled = true;
    setText(button, 'Logging out...');

    api('POST', '/api/auth/logout', null, function (error) {
      if (epoch !== state.epoch) return;

      state.logoutBusy = false;

      if (error) {
        button.disabled = false;
        setText(button, 'Log out');
        toast(error.message || 'Could not log out. Please try again.');
        return;
      }

      resetToAuth('');
      toast('You have been logged out.');
    });
  }

  /* ------------------------------------------------------------
     Visibility, network and events
     ------------------------------------------------------------ */

  function handleVisibilityChange() {
    if (pageHidden()) {
      stopListPoll();
      stopChatPoll();
      return;
    }

    if (state.screen === 'chat' && state.activeConversation) {
      scheduleChatPoll(0);
    } else if (state.screen === 'home' && state.user && !state.listInFlight) {
      loadConversations(false);
    }
  }

  function handleOnline() {
    if (state.screen === 'chat' && state.activeConversation) {
      scheduleChatPoll(0);
    } else if (state.screen === 'home' && state.user && !state.listInFlight) {
      loadConversations(false);
    }
  }

  function handleOffline() {
    stopListPoll();
    stopChatPoll();
    if (state.screen === 'chat' && state.activeConversation) {
      setChatStatus('You are offline. Messages will retry when the connection returns.');
    }
  }

  function bindEvents() {
    on($('auth-form'), 'submit', handleAuthSubmit);
    on($('auth-switch'), 'click', handleAuthSwitch);

    on($('search-form'), 'submit', doSearch);
    on($('refresh-convs'), 'click', function () {
      if (state.screen !== 'home' || state.listInFlight) return;
      stopListPoll();
      loadConversations(false);
    });
    on($('open-settings'), 'click', openSettings);
    on($('settings-back'), 'click', goHome);
    on($('logout-btn'), 'click', doLogout);
    on($('password-form'), 'submit', submitPassword);

    on($('chat-back'), 'click', goHome);
    on($('chat-form'), 'submit', handleSend);
    on($('chat-more'), 'click', function (e) {
      stopEvent(e);
      toggleChatMenu();
    });
    on($('chat-block'), 'click', function (e) {
      stopEvent(e);
      toggleBlock();
    });
    on($('chat-report-open'), 'click', function (e) {
      stopEvent(e);
      openReportDialog();
    });

    on($('report-form'), 'submit', submitReport);
    on($('report-cancel'), 'click', function (e) {
      stopEvent(e);
      closeReportDialog();
    });
    on($('overlay'), 'click', function (e) {
      if (eventTarget(e) === $('overlay')) closeReportDialog();
    });

    on(document, 'click', function () {
      hideChatMenu();
    });
    on(document, 'keydown', function (e) {
      var key = e.keyCode || e.which;
      if (key === 27) {
        hideChatMenu();
        if (isVisible($('overlay'))) closeReportDialog();
      }
    });

    on(window, 'resize', layoutChat);
    on(window, 'orientationchange', function () {
      setTimeout(layoutChat, 150);
    });

    if (document.addEventListener) {
      document.addEventListener('visibilitychange', handleVisibilityChange, false);
      document.addEventListener('webkitvisibilitychange', handleVisibilityChange, false);
    }

    on(window, 'online', handleOnline);
    on(window, 'offline', handleOffline);
  }

  function init() {
    bindEvents();
    setAuthMode('login');

    api('GET', '/api/auth/session', null, function (error, data) {
      if (!error && data.user) {
        enterApp(data.user);
        return;
      }
      if (state.screen !== 'auth') showScreen('auth');
      if (!('ontouchstart' in window)) {
        try {
          $('auth-username').focus();
        } catch (ignore) {}
      }
    });
  }

  init();
})();
