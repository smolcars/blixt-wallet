const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const babel = require('@babel/core');
const React = require('react');
const { act, create } = require('react-test-renderer');

global.IS_REACT_ACT_ENVIRONMENT = true;

function load(relativePath, imports) {
  const filename = path.join(__dirname, '..', relativePath);
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false,
    plugins: [
      ['@babel/plugin-transform-typescript', { isTSX: filename.endsWith('.tsx') }],
      '@babel/plugin-transform-react-jsx',
      '@babel/plugin-transform-modules-commonjs',
    ],
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', '__DEV__', code)(name => {
    assert.ok(Object.hasOwn(imports, name), `Unmocked import: ${name}`);
    return imports[name];
  }, module, module.exports, false);
  return module.exports.default;
}

async function mountSend(t, { platform = 'macos', useNfcReader = () => null } = {}) {
  const core = await import('@react-navigation/core');
  const { StackRouter } = await import('@react-navigation/routers');
  const EmptyScreen = () => null;
  let buttons, finishLookup, pendingPrompt, pendingLookup;
  const usePromptLightningAddress = load('src/hooks/usePromptLightningAddress.ts', {
    '../utils/alert': { Alert: { prompt: (_title, _message, actions) => { buttons = actions; } } },
    '../state/store': {
      useStoreActions: () => () => new Promise(resolve => { finishLookup = resolve; }),
    },
    '@react-navigation/core': core,
  });
  const Button = load('src/components/Button.tsx', {
    react: React,
    'native-base': { Button: 'NativeBaseButton' },
  });
  const SendCamera = load('src/windows/Send/SendCamera.tsx', {
    react: React,
    'react-native': {
      Pressable: 'Pressable', View: 'View',
      StyleSheet: { create: styles => styles, absoluteFill: {} },
    },
    '@react-navigation/native': core,
    '@react-native-clipboard/clipboard': { getString: async () => '' },
    'native-base': { Icon: 'Icon', Text: 'Text' },
    '../../components/Button': { Button },
    'react-i18next': { useTranslation: () => ({ t: key => key }) },
    '../../i18n/i18n.constants': { namespaces: { send: {} } },
    '../../hooks/useNfc': { useNfcReader },
    '../../utils/nfc': {},
    '../../components/Camera': React.forwardRef(({ children, active }, _ref) =>
      React.createElement('Camera', { active }, children)),
    '../../utils/constants': { PLATFORM: platform },
    '../../utils/build': { Chain: 'mainnet' },
    'react-native-status-bar-height': { getStatusBarHeight: () => 0 },
    '../../components/BarCodeMask': EmptyScreen,
    '../../components/GoBackIcon': EmptyScreen,
    '../../native-base-theme/variables/commonColor': { blixtTheme: {} },
    '../../state/store': { useStoreState: select => select({ lightning: { rpcReady: true } }) },
    '../../hooks/useEvaluateLightningCode': () => async () => null,
    '../../hooks/usePromptLightningAddress': usePromptLightningAddress,
    '../../utils': { toast: message => assert.fail(message) },
  });

  // Use real nested navigation and focus subscriptions; only native UI is stubbed.
  function Navigator(props) {
    const { state, descriptors, NavigationContent } = core.useNavigationBuilder(StackRouter, props);
    return React.createElement(NavigationContent, null, state.routes.map(route =>
      React.createElement(React.Fragment, { key: route.key }, descriptors[route.key].render())));
  }
  const Stack = core.createNavigatorFactory(Navigator)();
  function Send() {
    return React.createElement(Stack.Navigator, null,
      React.createElement(Stack.Screen, { name: 'SendCamera', component: SendCamera }));
  }
  const navigation = core.createNavigationContainerRef();
  let tree;
  await act(() => {
    tree = create(React.createElement(core.BaseNavigationContainer, { ref: navigation },
      React.createElement(Stack.Navigator, { initialRouteName: 'Send' },
        React.createElement(Stack.Screen, { name: 'Send', component: Send }),
        ...['LoadingModal', 'LNURL', 'Overview', 'Settings'].map(name =>
          React.createElement(Stack.Screen, { key: name, name, component: EmptyScreen })))));
  });
  t.after(async () => { await act(() => tree.unmount()); });

  return {
    tree, navigation,
    async openPrompt() {
      await act(() => {
        pendingPrompt = tree.root.findAllByType('Pressable')
          .find(node => node.props.accessibilityLabel === 'Enter Lightning address').props.onPress();
      });
    },
    async cancelPrompt() {
      await act(async () => {
        buttons.find(button => button.style === 'cancel').onPress();
        await pendingPrompt;
      });
    },
    async acceptPrompt() {
      await act(() => {
        pendingLookup = buttons.find(button => button.text === 'Ok').onPress('alice@example.com');
      });
      assert.equal(navigation.getCurrentRoute().name, 'LoadingModal');
    },
    async finish(found) {
      // Keep lookup completion and modal dismissal in the same React batch:
      // the promise resumes before useIsFocused has committed its new value.
      await act(async () => {
        finishLookup(found);
        await pendingLookup;
        await pendingPrompt;
      });
    },
  };
}

function nfcShortcut(tree) {
  const button = tree.root.findByProps({ accessibilityLabel: 'nfcButton' });
  assert.equal(button.type, 'Pressable');
  assert.equal(button.props.accessibilityRole, 'button');
  assert.equal(button.props.accessibilityLabel, 'nfcButton');
  assert.equal(button.findAllByType('Text').length, 0);
  const address = tree.root.findByProps({ accessibilityLabel: 'Enter Lightning address' });
  assert.equal(address.props.style.backgroundColor, undefined);
  assert.equal(button.props.style.backgroundColor, undefined);
  assert.deepEqual(address.parent.findAllByType('Icon').map(icon => icon.props.name), ['at', 'contactless-payment']);
  const wave = button.findByType('Icon');
  assert.equal(wave.props.type, 'MaterialCommunityIcons');
  assert.ok(wave.props.style.width > wave.props.style.fontSize);
  assert.ok(wave.props.style.lineHeight > wave.props.style.fontSize);
  return button;
}

test('Android NFC mode unmounts the QR camera, keeps listening and can switch back', async t => {
  let listening;
  const { tree } = await mountSend(t, {
    platform: 'android',
    useNfcReader(active) {
      listening = active;
      return active ? { readTag: () => assert.fail('Android already listens') } : null;
    },
  });
  assert.equal(tree.root.findByType('Camera').props.active, true);
  assert.equal(listening, true);
  await act(() => nfcShortcut(tree).props.onPress());
  assert.equal(tree.root.findAllByType('Camera').length, 0);
  assert.equal(listening, true);
  assert.ok(tree.root.findAllByType('Text').some(node => node.props.children === 'nfcHint'));
  const scanQr = tree.root.findByType('NativeBaseButton');
  assert.equal(scanQr.findByType('Text').props.children, 'scanQr');
  await act(() => scanQr.props.onPress());
  assert.equal(tree.root.findByType('Camera').props.active, true);
  assert.equal(listening, true);
});

test('the NFC wave opens the iPhone sheet on demand and cancellation restores QR scanning', async t => {
  const prompts = [];
  const { tree } = await mountSend(t, {
    platform: 'ios',
    useNfcReader: active => active ? {
      readTag: async prompt => { prompts.push(prompt); return null; },
    } : null,
  });
  assert.deepEqual(prompts, []);
  await act(async () => nfcShortcut(tree).props.onPress());
  assert.deepEqual(prompts, ['nfcPrompt']);
  assert.equal(tree.root.findByType('Camera').props.active, true);
});

test('the address shortcut stays available when NFC is unavailable', async t => {
  const { tree } = await mountSend(t, { platform: 'android' });
  const actions = tree.root.findByProps({ accessibilityLabel: 'Enter Lightning address' }).parent;
  assert.deepEqual(actions.findAllByType('Icon').map(icon => icon.props.name), ['at']);
  assert.equal(tree.root.findAllByProps({ accessibilityLabel: 'nfcButton' }).length, 0);
});

test('successful Lightning-address lookup opens PayRequest after closing LoadingModal', async t => {
  const h = await mountSend(t);
  await h.openPrompt();
  await h.acceptPrompt();
  assert.equal(h.tree.root.findByType('Camera').props.active, false);
  await h.finish(true);
  assert.equal(h.navigation.getCurrentRoute().name, 'LNURL');
  assert.deepEqual(h.navigation.getCurrentRoute().params, { screen: 'PayRequest' });
});

test('cancelling the address prompt restores scanning and allows another prompt', async t => {
  const h = await mountSend(t);
  for (let attempt = 0; attempt < 2; attempt++) {
    await h.openPrompt();
    assert.equal(h.tree.root.findByType('Camera').props.active, false);
    await h.cancelPrompt();
    assert.equal(h.navigation.getCurrentRoute().name, 'SendCamera');
    assert.equal(h.tree.root.findByType('Camera').props.active, true);
  }
});

test('unsuccessful address lookup returns to scanning without opening payment', async t => {
  const h = await mountSend(t);
  await h.openPrompt();
  await h.acceptPrompt();
  await h.finish(false);
  assert.equal(h.navigation.getCurrentRoute().name, 'SendCamera');
  assert.equal(h.tree.root.findByType('Camera').props.active, true);
});

test('address completion does not open payment when another screen covers Send', async t => {
  const h = await mountSend(t);
  await h.openPrompt();
  await act(() => { h.navigation.navigate('Settings'); });
  await h.acceptPrompt();
  await h.finish(true);
  assert.equal(h.navigation.getCurrentRoute().name, 'Settings');
  assert.deepEqual(h.navigation.getRootState().routes.map(route => route.name), ['Send', 'Settings']);
});

test('address completion does not open payment after Send unmounts', async t => {
  const h = await mountSend(t);
  await h.openPrompt();
  await h.acceptPrompt();
  await act(() => {
    h.navigation.resetRoot({ index: 1, routes: [{ name: 'Overview' }, { name: 'LoadingModal' }] });
  });
  assert.equal(h.tree.root.findAllByType('Camera').length, 0);
  await h.finish(true);
  assert.equal(h.navigation.getCurrentRoute().name, 'Overview');
});
