#include <iostream>
using namespace std;

struct ListNode {
    int val;
    ListNode* next;
    ListNode(int v) : val(v), next(nullptr) {}
};

ListNode* reverse(ListNode* head) {
    ListNode* prev = nullptr;
    ListNode* curr = head;
    while (curr) {
        ListNode* next = curr->next;
        curr->next = prev;
        prev = curr;
        curr = next;
    }
    return prev;
}

int main() {
    ListNode* head = new ListNode(1);
    ListNode* tail = head;
    for (int i = 2; i <= 4; i++) {
        tail->next = new ListNode(i);
        tail = tail->next;
    }
    head = reverse(head);
    while (head) {
        cout << head->val << " ";
        ListNode* old = head;
        head = head->next;
        delete old;
    }
    return 0;
}
