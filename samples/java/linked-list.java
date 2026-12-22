public class Main {
    static class ListNode {
        int val;
        ListNode next;

        ListNode(int val) {
            this.val = val;
        }
    }

    static ListNode reverse(ListNode head) {
        ListNode prev = null;
        ListNode curr = head;
        while (curr != null) {
            ListNode next = curr.next;
            curr.next = prev;
            prev = curr;
            curr = next;
        }
        return prev;
    }

    public static void main(String[] args) {
        ListNode head = new ListNode(1);
        ListNode tail = head;
        for (int i = 2; i <= 4; i++) {
            tail.next = new ListNode(i);
            tail = tail.next;
        }
        head = reverse(head);
        for (ListNode n = head; n != null; n = n.next) {
            System.out.print(n.val + " ");
        }
    }
}
