# PaneContentModule switches React Native's Back callback by its field name (predictive back).
-keepclassmembers class com.facebook.react.ReactActivity {
  *** mBackPressedCallback;
}
-keepclassmembers class androidx.activity.OnBackPressedCallback {
  public void setEnabled(boolean);
}
