import { View, type ViewProps, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';

/**
 * A box that slides on the UI thread and rests where React says. `resting` is where it stands between
 * flights, and it goes last on purpose. Reanimated keeps a slide's last values only until they are two
 * seconds old, and expects to have copied them into React's style by then. The copy is missed when
 * JavaScript is busy for that second (a big page loading), or when its copying timer has stopped, which
 * it does when its count of animated views reaches zero (each gesture view that goes counts twice).
 * The next render then draws an older copy, or with none the style the view was mounted with: the
 * first frame of its slide. The open screen stood at Home's old wide edge, the Duo's sidebar stayed
 * slid away, and a file opened beside the chat went back to the right edge, half faded. During a
 * flight Reanimated's values, which it puts over any React render, still win, so `resting` changes
 * only once a flight has landed.
 */
function RestingBox({ resting, style, ...props }: ViewProps & { resting: ViewStyle }) {
  return <View {...props} style={[style, resting]} />;
}
export const AnimatedRestingBox = Animated.createAnimatedComponent(RestingBox);
