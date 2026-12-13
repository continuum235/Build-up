import React from "react";
import { NavigationContainer } from "@react-navigation/native";
import AppNavigator from "./src/navigation/AppNavigator";
import { ProfileProvider } from "./src/context/ProfileContext";
import { AuthProvider } from "./src/context/AuthContext";
import { LanguageProvider } from "./src/context/LanguageContext";
import { RealtimeProvider } from "./src/services/realtime";

const App: React.FC = () => {
  return (
    <AuthProvider>
      <RealtimeProvider>
        <LanguageProvider>
          <ProfileProvider>
            <NavigationContainer>
              <AppNavigator />
            </NavigationContainer>
          </ProfileProvider>
        </LanguageProvider>
      </RealtimeProvider>
    </AuthProvider>
  );
};

export default App;
