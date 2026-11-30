# Spec Delta

## MODIFIED Requirements

### Requirement: Render cache
A finished still or storyboard SHALL be stored and reused for later requests for the same capture of the same report comment, since reports never change; the original report's renders are stored under the request's id. Stored renders SHALL be deleted with their project. A change to how images are drawn SHALL invalidate older stored renders.

#### Scenario: Second request
- **WHEN** an agent asks for the same report's images twice
- **THEN** the second request is answered from the stored images without starting a render
