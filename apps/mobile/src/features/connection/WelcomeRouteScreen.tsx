import { useAuth, useClerk, useSSO } from "@clerk/expo";
import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import * as Linking from "expo-linking";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, StatusBar, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { WelcomeIntro } from "../../components/ui/WelcomeIntro";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { environmentCatalog } from "../../connection/catalog";
import { releaseLaunchSplashForWelcome } from "../../lib/launch-splash";
import { resetRootStack } from "../../lib/root-stack-reset";
import { AuthProviderIcon, type AuthOAuthProvider } from "../cloud/AuthProviderIcons";

// Backgrounds match the native splash and the edges of the welcome artwork.
const palettes = {
  dark: {
    background: "#000000",
    foreground: "#ffffff",
    muted: "#aaa9b2",
    underline: "#626168",
    buttonBg: "rgba(255, 255, 255, 0.06)",
    buttonPressedBg: "rgba(255, 255, 255, 0.12)",
    buttonBorder: "rgba(255, 255, 255, 0.15)",
    statusBar: "light-content",
  },
  light: {
    background: "#ffffff",
    foreground: "#000000",
    muted: "#6c6b74",
    underline: "#b4b3ba",
    buttonBg: "rgba(0, 0, 0, 0.035)",
    buttonPressedBg: "rgba(0, 0, 0, 0.08)",
    buttonBorder: "rgba(0, 0, 0, 0.12)",
    statusBar: "dark-content",
  },
} as const;

type WelcomeOAuthStrategy = "oauth_apple" | "oauth_github" | "oauth_google";

const OAUTH_PROVIDERS: ReadonlyArray<{
  readonly id: AuthOAuthProvider;
  readonly strategy: WelcomeOAuthStrategy;
  readonly label: string;
}> = [
  // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name stays in English
  { id: "apple", strategy: "oauth_apple", label: "Apple" },
  { id: "github", strategy: "oauth_github", label: "GitHub" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- provider brand name stays in English
  { id: "google", strategy: "oauth_google", label: "Google" },
];

function enabledOAuthProviders(clerk: object): ReadonlyArray<(typeof OAUTH_PROVIDERS)[number]> {
  const env =
    "__internal_environment" in clerk
      ? (
          clerk as {
            __internal_environment?: {
              userSettings?: { authenticatableSocialStrategies?: readonly string[] };
            };
          }
        ).__internal_environment
      : undefined;
  const social = env?.userSettings?.authenticatableSocialStrategies;
  if (!social || social.length === 0) return OAUTH_PROVIDERS;
  const enabled = OAUTH_PROVIDERS.filter((provider) => social.includes(provider.strategy));
  return enabled.length > 0 ? enabled : OAUTH_PROVIDERS;
}

type WelcomeSsoResult = "signed_in" | "cancelled" | "fallback" | "error";

async function runWelcomeSso(
  startSSOFlow: ReturnType<typeof useSSO>["startSSOFlow"],
  strategy: WelcomeOAuthStrategy,
): Promise<WelcomeSsoResult> {
  try {
    const result = await startSSOFlow({
      strategy,
      redirectUrl: Linking.createURL("sso-callback"),
    });
    if (result.createdSessionId && result.setActive) {
      await result.setActive({ session: result.createdSessionId });
      return "signed_in";
    }
    const sessionType = String(result.authSessionResult?.type ?? "");
    if (sessionType === "cancel" || sessionType === "dismiss") {
      return "cancelled";
    }
    // Second factor, client trust, or missing sign-up fields fall back to Clerk's native AuthView.
    return "fallback";
  } catch {
    return "error";
  }
}

export function WelcomeRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  const insets = useSafeAreaInsets();
  const pair = gt`Connect locally instead`;
  const focused = useIsFocused();
  const colors = palettes[useControlTheme().colorScheme];
  const clerk = useClerk();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { startSSOFlow } = useSSO();
  const attemptRef = useRef(0);
  const [busyProvider, setBusyProvider] = useState<AuthOAuthProvider | null>(null);
  const paired = useAtomValue(
    environmentCatalog.catalogValueAtom,
    (catalog) => catalog.entries.size > 0,
  );
  const providers = isLoaded ? enabledOAuthProviders(clerk) : OAUTH_PROVIDERS;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- React mounts Welcome before iOS presents it; hiding the launch splash before then shows what is under it.
  useEffect(
    () =>
      navigation.addListener("transitionEnd", (event) => {
        if (!event.data.closing) releaseLaunchSplashForWelcome();
      }),
    [navigation],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clerk and pairing finish outside this screen. Leave any link or subsequent setup sheet in control.
  useEffect(() => {
    if (focused) {
      if (isSignedIn || paired) navigation.goBack();
      return;
    }
    const routes = navigation.getState()?.routes;
    if (
      isSignedIn &&
      routes?.at(-2)?.name === "Welcome" &&
      routes.at(-1)?.name === "SettingsAuth"
    ) {
      resetRootStack(navigation, (state) => ({
        ...state,
        index: state.index - 2,
        routes: state.routes.slice(0, -2),
      }));
    }
  }, [focused, isSignedIn, navigation, paired]);

  const handleOAuth = async (provider: (typeof OAUTH_PROVIDERS)[number]) => {
    if (busyProvider !== null || !isLoaded) return;
    const current = ++attemptRef.current;
    const isCurrent = () => current === attemptRef.current;
    setBusyProvider(provider.id);
    const outcome = await runWelcomeSso(startSSOFlow, provider.strategy);
    if (!isCurrent()) return;
    setBusyProvider(null);
    if (outcome === "fallback") {
      navigation.navigate("SettingsAuth");
    } else if (outcome === "error") {
      Dialog.alert(gt`Could not sign in`, gt`Try again, or connect locally instead.`);
    }
  };

  const openFallbackAuth = () => {
    attemptRef.current += 1;
    setBusyProvider(null);
    navigation.navigate("SettingsAuth");
  };

  const openLocalPairing = () => {
    attemptRef.current += 1;
    setBusyProvider(null);
    navigation.navigate("ConnectionsNew", { mode: "direct" });
  };

  return (
    <View className="flex-1" style={{ backgroundColor: colors.background }}>
      {focused ? <StatusBar barStyle={colors.statusBar} /> : null}
      <ScreenScrollView
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          alignItems: "center",
          paddingTop: insets.top,
          paddingBottom: Math.max(insets.bottom, 20) + 24,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
      >
        <WelcomeIntro contentHeight={440}>
          <Text
            accessibilityRole="header"
            className="text-center font-t3-bold"
            style={{ fontSize: 32, lineHeight: 39, letterSpacing: -1.25, color: colors.foreground }}
          >
            {gt`Welcome to ${{ product: "T3 Code" }}`}
          </Text>
          <Text
            className="mt-2.5 max-w-[260px] text-center"
            style={{ fontSize: 16, lineHeight: 23, color: colors.muted }}
          >
            {gt`Sign in once to connect to all your computers.`}
          </Text>
          <View className="mt-7 w-full gap-2.5">
            {providers.map((provider) => {
              const label = gt`Sign in with ${{ provider: provider.label }}`;
              const loading = busyProvider === provider.id;
              const disabled = !isLoaded || busyProvider !== null;
              return (
                <Pressable
                  key={provider.id}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ disabled, busy: loading }}
                  disabled={disabled}
                  onPress={() => void handleOAuth(provider)}
                  className="min-h-[50px] w-full flex-row items-center gap-3 rounded-[14px] border px-4 py-3 disabled:opacity-50"
                  style={({ pressed }) => ({
                    backgroundColor: pressed ? colors.buttonPressedBg : colors.buttonBg,
                    borderColor: colors.buttonBorder,
                  })}
                >
                  <View className="size-5 items-center justify-center">
                    {loading ? (
                      <AppActivityIndicator color={colors.foreground} size="small" />
                    ) : (
                      <AuthProviderIcon
                        provider={provider.id}
                        size={18}
                        color={colors.foreground}
                      />
                    )}
                  </View>
                  <Text
                    className="min-w-0 flex-1 font-t3-medium"
                    style={{ fontSize: 16, color: colors.foreground }}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Sign in with email or passkey`}
              disabled={busyProvider !== null}
              onPress={openFallbackAuth}
              className="min-h-[50px] w-full flex-row items-center gap-3 rounded-[14px] border px-4 py-3 disabled:opacity-50"
              style={({ pressed }) => ({
                backgroundColor: pressed ? colors.buttonPressedBg : colors.buttonBg,
                borderColor: colors.buttonBorder,
              })}
            >
              <View className="size-5 items-center justify-center">
                <SymbolView
                  name="envelope.badge"
                  size={17}
                  tintColor={colors.foreground}
                  type="monochrome"
                />
              </View>
              <Text
                className="min-w-0 flex-1 font-t3-medium"
                style={{ fontSize: 16, color: colors.foreground }}
              >
                {gt`Sign in with email or passkey`}
              </Text>
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={pair}
            accessibilityHint={gt`Pair with a QR code or address`}
            onPress={openLocalPairing}
            className="mt-2 min-h-[48px] w-full items-center justify-center px-4 py-3 active:opacity-70"
          >
            <Text
              className="text-center underline"
              style={{ fontSize: 15, color: colors.muted, textDecorationColor: colors.underline }}
            >
              {pair}
            </Text>
          </Pressable>
        </WelcomeIntro>
      </ScreenScrollView>
    </View>
  );
}
