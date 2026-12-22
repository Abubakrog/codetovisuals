import java.util.*;

public class Main {
    public static void main(String[] args) {
        String[] words = {"red", "blue", "red", "green", "blue", "red"};
        Map<String, Integer> counts = new HashMap<>();
        List<String> order = new ArrayList<>();
        for (String w : words) {
            if (!counts.containsKey(w)) {
                order.add(w);
            }
            counts.put(w, counts.getOrDefault(w, 0) + 1);
        }
        for (String w : order) {
            System.out.println(w + ": " + counts.get(w));
        }
    }
}
