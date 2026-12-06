import XCTest
@testable import ZCADiPad

final class ExternalLinksTests: XCTestCase {
    func testAcceptsEachApprovedPageExactly() {
        for link in ExternalLinks.approved {
            XCTAssertEqual(ExternalLinks.approvedURL(URL(string: link))?.absoluteString, link)
        }
    }

    func testRefusesEverythingElse() {
        for link in [
            "http://zcad.app/privacy",
            "https://zcad.app/privacy?next=evil",
            "https://zcad.app/privacy#top",
            "https://zcad.app:8443/privacy",
            "https://user@zcad.app/privacy",
            "https://zcad.app/privacy/",
            "https://zcad.app/",
            "https://example.com/",
            "zcad-ipad://app/privacy",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hello",
        ] {
            XCTAssertNil(ExternalLinks.approvedURL(URL(string: link)), link)
        }
        XCTAssertNil(ExternalLinks.approvedURL(nil))
    }
}
