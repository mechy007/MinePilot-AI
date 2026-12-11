package ai.minepilot.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class TacticalIsometricMathTest {
    @Test public void centerProjectsToOrigin() {
        float[] pt = TacticalIsometricView.projectIsometric(0f, 0f, 150f, 100f, 80f, 24f);
        assertNotNull(pt);
        assertEquals(150f, pt[0], 0.001f);
        assertEquals(100f, pt[1], 0.001f);
    }

    @Test public void eastProjectsRightAndSouthProjectsLower() {
        float[] east = TacticalIsometricView.projectIsometric(12f, 0f, 100f, 100f, 80f, 24f);
        float[] south = TacticalIsometricView.projectIsometric(0f, 12f, 100f, 100f, 80f, 24f);
        assertNotNull(east);
        assertNotNull(south);
        assertTrue(east[0] > 100f);
        assertTrue(south[0] < 100f);
        assertTrue(east[1] > 100f);
        assertTrue(south[1] > 100f);
    }

    @Test public void invalidCoordinatesReturnNull() {
        assertNull(TacticalIsometricView.projectIsometric(Float.NaN, 0f, 100f, 100f, 80f, 24f));
        assertNull(TacticalIsometricView.projectIsometric(0f, 0f, 100f, 100f, 80f, 0f));
    }
}
