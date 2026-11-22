import { render, screen } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import { SideScroll } from '../src/components/SideScroll';

describe('SideScroll', () => {
  it('does not grow its sideways scroller to fill a hugging bubble', async () => {
    // A horizontal ScrollView is flexGrow 1 by default; inside a bubble measured against the
    // window that filled the space left, so a code reply came out about 1,000 points tall.
    await render(
      <SideScroll fade="#fff" testID="well">
        <Text>a long line</Text>
      </SideScroll>
    );
    expect(StyleSheet.flatten(screen.getByTestId('well').props.style)).toMatchObject({ flexGrow: 0 });
  });
});
